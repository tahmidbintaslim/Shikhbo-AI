import { describe, expect, test } from "bun:test";
import { allFound, expand, terms } from "../supabase/functions/peace-api/terms";

describe("peace search words", () => {
  test("adds the translations' words for everyday Bangla ones, endings included", () => {
    expect(expand("রোজার ফজিলত")).toContain("রোযা");
    expect(expand("অজু করার নিয়ম")).toContain("ওযু");
  });
  test("leaves other questions as typed", () => {
    expect(expand("an interesting story")).toBe("an interesting story");
    expect(expand("রোদ")).toBe("রোদ");
  });
  test("drops filler words and endings, in composed or decomposed letters", () => {
    expect(terms("ধৈর্যের পুরস্কার কী?")).toEqual(["ধৈর্য", "পুরস্কা"]);
    const both = ["দয়া".normalize("NFC"), "দ\u09dfা"];
    for (const form of both) expect(terms(form)).toEqual(both);
    expect(terms("What does he say about neighbours?")).toEqual(["he", "neighbour"]);
  });
  test("looks for ো written as one character or as two, as the Quran text has it", () => {
    expect(terms("রোজা")).toEqual(expect.arrayContaining(["র\u09cbজা", "র\u09c7\u09beজা"]));
  });
  test("a low score is trusted only when every word asked for is in the texts", () => {
    const verse = "তোমাদের উপর র\u09c7\u09beজা ফরয করা হয়েছে";
    expect(allFound("রোজা কেন ফরজ?", [verse])).toBe(true);
    expect(allFound("রোজা রাখার রেসিপি", [verse])).toBe(false);
    expect(allFound("best laptop 2026", ["the best of provision"])).toBe(false);
    expect(allFound("কী কেন?", [verse])).toBe(false);
  });
  test("only letters reach the database pattern", () => {
    expect(terms("(a|b)* \\m .+ mercy's 100%")).toEqual(["merc"]);
  });
});
