#!/usr/bin/env python3
"""OCR the NCTB Class 1-5 textbooks with Gemini and send each page to textbook-ingest.

usage: books-ocr.py <primary-2026.json> <state-dir> [--dry-run]

- Page ids/sources match what is already indexed: "<medium>-<file>-p<N>" / "<file>, page <N>".
- <state-dir>/done.json maps "<medium>|<file>" to pages already indexed (seeded from Supabase);
  <state-dir>/state.json records pages sent since, so a restart resumes where it stopped.
- The ingest secret comes from ENGINE_SECRET, or from the proxy in a Claude cloud session.
- Stops with "DAILY LIMIT reached" when every Gemini model's daily quota is used.
"""
import base64, unicodedata, json, os, re, subprocess, sys, time, urllib.error, urllib.request

MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"]
INGEST = "https://nbsbfhtsnitkchclxlwx.supabase.co/functions/v1/textbook-ingest"
# Run locally with ENGINE_SECRET set; in a Claude cloud session the proxy injects the header instead.
INGEST_HEADERS = {"x-engine-secret": os.environ["ENGINE_SECRET"]} if os.environ.get("ENGINE_SECRET") else {}
SUBJECT = {"আমার বাংলা বই": "Bangla", "English for Today": "English", "English For Today": "English",
           "প্রাথমিক গণিত": "Math", "প্রাথমিক বিজ্ঞান": "Science", "বাংলাদেশ ও বিশ্বপরিচয়": "Global Studies",
           "ইসলাম শিক্ষা": "Islam Studies", "হিন্দুধর্ম শিক্ষা": "Hindu Religion",
           "বৌদ্ধধর্ম শিক্ষা": "Buddhist Religion", "খ্রিষ্টধর্ম শিক্ষা": "Christian Religion"}
SUBJECT = {unicodedata.normalize("NFC", k): v for k, v in SUBJECT.items()}  # titles mix NFC/NFD
PROMPT = ("Transcribe every piece of text on this textbook page exactly as printed, in its original "
          "language (Bangla and/or English), in natural reading order. Keep headings, numbered items, "
          "exercises and maths expressions. Output plain text only, no commentary. "
          "If the page has no text, output nothing.")


class DailyLimit(Exception):
    pass


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def clean(t):
    # OCR sometimes loops on fill-in dots/dashes; squash runs and stay under the 20,000-char ingest limit.
    return re.sub(r"([.\-_…·।])\1{4,}", r"\1\1\1", t).strip()[:19000]


def file_name(book, books):
    # Books shared by both media (same PDF) carry no suffix, matching the existing rows.
    name = f"Class {book['class']} {SUBJECT[unicodedata.normalize('NFC', book['title'])]}"
    if book["medium"] == "english" and not any(
            b["url"] == book["url"] and b["medium"] == "bengali" for b in books):
        name += " (English version)"
    return name + ".pdf"


def post(url, body, headers, timeout=120):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"content-type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


exhausted = set()


def ocr(jpg):
    img = base64.b64encode(open(jpg, "rb").read()).decode()
    body = {"contents": [{"parts": [{"text": PROMPT}, {"inline_data": {"mime_type": "image/jpeg", "data": img}}]}],
            "generationConfig": {"temperature": 0, "maxOutputTokens": 8192}}
    for attempt in range(6):
        live = [m for m in MODELS if m not in exhausted]
        if not live:
            raise DailyLimit("gemini: every model's daily quota is used")
        model = live[0]
        try:
            r = post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent", body,
                     {"x-goog-api-key": os.environ["GEMINI_API_KEY"]})
            parts = (r.get("candidates") or [{}])[0].get("content", {}).get("parts", [])
            return "".join(p.get("text", "") for p in parts)
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf8", "ignore")
            if e.code == 429 and ("PerDay" in msg or "per day" in msg.lower()):
                log("daily quota used:", model); exhausted.add(model); continue
            if e.code == 404:
                exhausted.add(model); continue
            if e.code in (429, 500, 503):
                time.sleep(20 * (attempt + 1)); continue
            raise
        except (TimeoutError, ConnectionError, urllib.error.URLError):
            time.sleep(15)
    return None  # skipped; retried on the next run


def send(batch, dry):
    if dry or not batch:
        return
    for attempt in range(4):
        try:
            post(INGEST, {"pages": batch}, INGEST_HEADERS); return
        except urllib.error.HTTPError as e:
            msg = e.read().decode("utf8", "ignore")[:300]
            if e.code in (502, 503, 504) and attempt < 3:
                time.sleep(30); continue
            raise RuntimeError(f"ingest {e.code}: {msg}")
        except (TimeoutError, ConnectionError, urllib.error.URLError):
            time.sleep(30)
    raise RuntimeError("ingest unreachable")


def main():
    books_json, sd = sys.argv[1], sys.argv[2]
    dry = "--dry-run" in sys.argv
    if not dry:  # an empty batch is 400 with the injected secret, 401 without; don't spend OCR quota then
        try:
            post(INGEST, {"pages": []}, INGEST_HEADERS)
        except urllib.error.HTTPError as e:
            if e.code == 401:
                log("NO INGEST SECRET: set ENGINE_SECRET (shikhbo.engine_config.secret) or save it as a network secret"); return
    books = json.load(open(books_json))["books"]
    done = json.load(open(os.path.join(sd, "done.json")))
    state_p = os.path.join(sd, "state.json")
    state = json.load(open(state_p)) if os.path.exists(state_p) else {}
    pdf_dir = os.path.join(sd, "pdf"); os.makedirs(pdf_dir, exist_ok=True)
    seen = set()  # Class 4-5 keys only

    def complete(key):
        if key in done and key not in done["_partial"]:
            return True  # fully indexed before this rebuild
        st = state.get(key)
        return bool(st and st.get("total")) and \
            len(set(range(1, done.get(key, 0) + 1)) | set(st["pages"])) >= st["total"]
    for b in books:
        if b["class"] <= 3:
            continue  # Classes 1-3 fully indexed before this rebuild (older file names)
        name = file_name(b, books)
        key = f"{b['medium']}|{name}"
        if key in seen:
            continue
        seen.add(key)
        if complete(key):
            continue
        have = set(range(1, done.get(key, 0) + 1)) | set(state.get(key, {}).get("pages", []))
        pdf = os.path.join(pdf_dir, re.sub(r"[^\w.() -]", "_", f"{b['medium']}-{name}"))
        if not os.path.exists(pdf):
            log("download", key)
            try:
                subprocess.run(["curl", "-sSfL", "--retry", "3", "--max-time", "900", "-o", pdf + ".part", b["url"]],
                               check=True)
                os.rename(pdf + ".part", pdf)
            except subprocess.CalledProcessError as e:
                log("SKIP download failed", key, e.returncode); continue
        info = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True).stdout
        total = int(re.search(r"Pages:\s+(\d+)", info).group(1))
        state.setdefault(key, {"pages": []})["total"] = total
        log(key, f"{len(have)}/{total} pages indexed")
        batch, skipped = [], 0
        for n in range(1, total + 1):
            if n in have:
                continue
            jpg = os.path.join(pdf_dir, "page")
            subprocess.run(["pdftoppm", "-r", "110", "-jpeg", "-f", str(n), "-l", str(n), "-singlefile", pdf, jpg],
                           check=True)
            try:
                text = ocr(jpg + ".jpg")
            except DailyLimit as e:
                send(batch, dry); json.dump(state, open(state_p, "w"))
                log("DAILY LIMIT reached, stopping:", e); return
            if text is None:
                skipped += 1; log("SKIP page", key, n); continue
            text = clean(text)
            if text:
                batch.append({"id": f"{b['medium']}-{name}-p{n}", "grade": b["class"], "medium": b["medium"],
                              "source": f"{name}, page {n}", "text": f"[Page: {n}] {text}"})
            state[key]["pages"].append(n)
            if len(batch) >= 4:
                send(batch, dry); batch = []; json.dump(state, open(state_p, "w"))
            if dry:
                log("dry-run page", n, repr(text[:200])); return
        send(batch, dry); json.dump(state, open(state_p, "w"))
        if not skipped:
            os.remove(pdf)
            log("done", key)
    log("ALL BOOKS DONE" if all(complete(k) for k in seen) else "run finished")


if __name__ == "__main__":
    main()
