"use client";
import { useEffect, useState, type ComponentType } from "react";
import { useChatContext } from "@/components/ChatProvider";

const T = {
  bn: { loading: "প্রশ্নের ঘর খোলা হচ্ছে", failed: "প্রশ্নের ঘরটি খোলা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করো।", retry: "আবার চেষ্টা করো" },
  en: { loading: "Opening the question box", failed: "The question box did not open. Check the internet connection and try again.", retry: "Try again" },
} as const;

/**
 * Loads the chat box after the page, in the browser only: the conversation
 * saved in this browser is not on the server, so it is never part of the
 * server-rendered page. On a slow connection the box says it is opening; if
 * the download fails, it says so and offers to reload instead of staying blank.
 */
export default function ChatAutoMount() {
  const { locale } = useChatContext();
  const [Comp, setComp] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let mounted = true;
    import("./ChatInterface")
      .then((mod) => {
        if (mounted) setComp(() => mod.default);
      })
      .catch((err) => {
        console.warn("Failed to load ChatInterface:", err);
        if (mounted) setFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  if (Comp) return <Comp />;
  const t = T[locale];
  if (failed) {
    return (
      <div role="alert">
        <p className="error">{t.failed}</p>
        {/* A reload, not a second import(): a failed chunk download can stay cached. */}
        <button type="button" className="btn btn-outline mt-4" onClick={() => window.location.reload()}>
          {t.retry}
        </button>
      </div>
    );
  }
  return (
    <p role="status" className="muted">
      <span className="dots">{t.loading}</span>
    </p>
  );
}
