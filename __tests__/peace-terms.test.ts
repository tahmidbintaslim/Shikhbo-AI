import { describe, expect, test } from "bun:test";
import { expand, terms } from "../supabase/functions/peace-api/terms";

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
    expect(terms(both[0])).toEqual(both);
    expect(terms(both[1])).toEqual(both);
    expect(terms("What does he say about neighbours?")).toEqual(["he", "neighbour"]);
  });
  test("only letters reach the database pattern", () => {
    expect(terms("(a|b)* \\m .+ mercy's 100%")).toEqual(["merc"]);
  });
});
