import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me, components } from "@masaha/contracts";
import { ApiError, api } from "@/lib/api";
import { ArticleReaderScreen, KeyedArticleReader } from "../ArticleReaderScreen";
import { LibraryScreen } from "../LibraryScreen";

/**
 * ARENA-009 (GPT on #39): a read counts as recorded only after the API accepted it; a publication
 * in between reloads the article and records it against the new version; no zone and other
 * failures are shown, not swallowed; access problems are told apart (guest, referral, 404).
 */
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace, back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/participant/library/test-usable",
  useSearchParams: () => new URLSearchParams(),
}));

type Article = components["schemas"]["Article"];
const me = (emailVerified = true): Me => ({
  accountId: "p1",
  name: "مشارك",
  roles: ["user"],
  permissions: [],
  pendingConsents: [],
  guest: !emailVerified,
  emailVerified,
});
const article = (versionId: string, title: string): Article => ({
  versionId,
  approvalStatus: "experimental",
  key: "test-usable",
  title,
  language: "ar",
  stage: null,
  faith: null,
  readingMinutes: 2,
  paragraphs: ["نص تجريبي للاختبار"],
});
const problem = (status: number, code?: string) =>
  new ApiError(status, {
    type: "about:blank",
    title: "t",
    status,
    ...(code ? { code } : {}),
  } as never);

/** Records the DOM text at every COMMIT (layout phase, before passive effects run). */
const commits: string[] = [];
function CommitProbe() {
  useLayoutEffect(() => {
    commits.push(document.body.textContent ?? "");
  });
  return null;
}
const keyed = (accountId: string) => (
  <>
    <KeyedArticleReader me={{ ...me(), accountId }} articleKey="test-usable" />
    <CommitProbe />
  </>
);

afterEach(() => {
  vi.restoreAllMocks();
  replace.mockReset();
});

describe("ArticleReaderScreen", () => {
  it("shows 'recorded' only after the API accepts the read", async () => {
    let accept: () => void = () => undefined;
    vi.spyOn(api, "request").mockImplementation(async (path: string) => {
      if (path.startsWith("/library/articles/")) return article("v1", "مقال تجريبي");
      return new Promise((resolve) => (accept = () => resolve({})));
    });
    render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
    await screen.findByTestId("article-reader");
    expect(screen.queryByTestId("read-recorded")).toBeNull();
    accept();
    await screen.findByTestId("read-recorded");
  });

  it("a publication in between reloads the article and records it against the new version", async () => {
    let version = "v1";
    const posted: unknown[] = [];
    vi.spyOn(api, "request").mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path.startsWith("/library/articles/"))
        return article(version, version === "v1" ? "قديم" : "جديد");
      // «المقال التالي» reads the list once the read is recorded; it is not a read record.
      if (path === "/library") return { articles: [] };
      posted.push(init?.body);
      if (posted.length === 1) {
        version = "v2";
        throw problem(409, "CONTENT_VERSION_STALE");
      }
      return {};
    });
    render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
    await screen.findByTestId("read-recorded");
    expect(screen.getByText("جديد")).toBeTruthy();
    expect(posted).toEqual([
      expect.objectContaining({ versionId: "v1" }),
      expect.objectContaining({ versionId: "v2" }),
    ]);
  });

  it("no tracking zone offers the way to set one; another failure offers a retry", async () => {
    vi.spyOn(api, "request").mockImplementation(async (path: string) => {
      if (path.startsWith("/library/articles/")) return article("v1", "مقال");
      throw problem(409, "TIME_ZONE_REQUIRED");
    });
    const view = render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
    await screen.findByTestId("read-no-zone");
    expect(
      screen.getByRole("link", { name: "حدّدها في المتابعة اليومية" }).getAttribute("href"),
    ).toBe("/participant/tracking");
    view.unmount();

    let calls = 0;
    vi.spyOn(api, "request").mockImplementation(async (path: string) => {
      if (path.startsWith("/library/articles/")) return article("v1", "مقال");
      calls += 1;
      if (calls === 1) throw problem(500);
      return {};
    });
    render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
    await screen.findByTestId("read-failed");
    expect(screen.queryByTestId("read-recorded")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "أعد المحاولة" }));
    await screen.findByTestId("read-recorded");
  });

  it("a response for an earlier article or account never lands on the current one", async () => {
    const gets: Record<string, (value: Article) => void> = {};
    const posted: string[] = [];
    vi.spyOn(api, "request").mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path.startsWith("/library/articles/")) {
        const key = decodeURIComponent(path.split("/").pop()!);
        return new Promise<Article>((resolve) => (gets[key] = resolve));
      }
      posted.push((init?.body as { articleKey: string }).articleKey);
      return {};
    });
    const view = render(<ArticleReaderScreen me={me()} articleKey="a-first" />);
    view.rerender(<ArticleReaderScreen me={me()} articleKey="b-second" />);
    await waitFor(() => expect(gets["b-second"]).toBeTruthy());
    gets["b-second"]!({ ...article("v1", "المقال الثاني"), key: "b-second" });
    await screen.findByTestId("read-recorded");
    gets["a-first"]!({ ...article("v1", "المقال الأول"), key: "a-first" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("المقال الثاني")).toBeTruthy();
    expect(screen.queryByText("المقال الأول")).toBeNull();
    expect(posted).toEqual(["b-second"]); // the late response of the first opening recorded nothing

    // Another verified account on the same mounted screen opens afresh.
    const before = Object.keys(gets).length;
    view.rerender(<ArticleReaderScreen me={{ ...me(), accountId: "p2" }} articleKey="b-second" />);
    await waitFor(() => expect(Object.keys(gets).length).toBe(before)); // same key → replaced resolver
    expect(screen.queryByTestId("read-recorded")).toBeNull();
  });

  it("as the route mounts it, an account switch starts clean on its FIRST render and a late GET sends nothing", async () => {
    const gets: { key: string; resolve: (value: Article) => void }[] = [];
    const posts: string[] = [];
    vi.spyOn(api, "request").mockImplementation(async (path: string, init?: { body?: unknown }) => {
      if (path.startsWith("/library/articles/")) {
        return new Promise<Article>((resolve) => gets.push({ key: path, resolve }));
      }
      posts.push((init?.body as { articleKey: string }).articleKey);
      return {};
    });
    const view = render(keyed("p1"));
    await waitFor(() => expect(gets).toHaveLength(1));
    gets[0]!.resolve(article("v1", "مقال الحساب الأول"));
    await screen.findByTestId("read-recorded");
    expect(posts).toEqual(["test-usable"]);

    // Account 2 takes over the screen: its FIRST committed render shows nothing of account 1.
    commits.length = 0;
    view.rerender(keyed("p2"));
    expect(commits[0]).toBeDefined();
    expect(commits[0]).not.toContain("مقال الحساب الأول");
    expect(commits[0]).not.toContain("تم تسجيل القراءة");
    expect(screen.queryByTestId("read-recorded")).toBeNull();
    await waitFor(() => expect(gets).toHaveLength(2));
    view.unmount();

    // A GET still pending when the account changes: its late response sends no POST and shows nothing.
    const late = render(
      <KeyedArticleReader me={{ ...me(), accountId: "p3" }} articleKey="test-usable" />,
    );
    await waitFor(() => expect(gets).toHaveLength(3));
    late.rerender(
      <KeyedArticleReader me={{ ...me(), accountId: "p4" }} articleKey="test-usable" />,
    );
    await waitFor(() => expect(gets).toHaveLength(4));
    gets[2]!.resolve(article("v1", "رد متأخر"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts).toEqual(["test-usable"]);
    expect(screen.queryByText("رد متأخر")).toBeNull();
    gets[3]!.resolve(article("v1", "مقال الحساب الرابع"));
    await screen.findByTestId("read-recorded");
    expect(posts).toEqual(["test-usable", "test-usable"]);
  });

  it("every retry of one opening sends the opening's timestamp, also after local midnight", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-28T20:59:50Z")); // 23:59:50 in Riyadh
      const bodies: { readAt: string; versionId: string }[] = [];
      let version = "v1";
      vi.spyOn(api, "request").mockImplementation(
        async (path: string, init?: { body?: unknown }) => {
          if (path.startsWith("/library/articles/")) return article(version, "مقال");
          if (path === "/library") return { articles: [] };
          bodies.push(init?.body as { readAt: string; versionId: string });
          if (bodies.length === 1) {
            vi.setSystemTime(new Date("2026-11-28T21:00:30Z")); // past midnight in Riyadh
            throw problem(500);
          }
          if (bodies.length === 2) {
            version = "v2";
            throw problem(409, "CONTENT_VERSION_STALE");
          }
          return {};
        },
      );
      render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
      await screen.findByTestId("read-failed");
      fireEvent.click(screen.getByRole("button", { name: "أعد المحاولة" }));
      await screen.findByTestId("read-recorded");
      expect(bodies.map((b) => b.readAt)).toEqual([
        "2026-11-28T20:59:50.000Z",
        "2026-11-28T20:59:50.000Z",
        "2026-11-28T20:59:50.000Z",
      ]);
      expect(bodies.map((b) => b.versionId)).toEqual(["v1", "v1", "v2"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells access problems apart: guest, referral, stale notice, 404, other", async () => {
    const request = vi.spyOn(api, "request");
    const guest = render(<ArticleReaderScreen me={me(false)} articleKey="test-usable" />);
    expect(screen.getByTestId("library-guest")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    guest.unmount();

    for (const [error, testId] of [
      [problem(409, "PATHWAY_REFERRAL_ACTIVE"), "library-referral"],
      [problem(404), "library-not-found"],
      [problem(503), "library-error"],
    ] as const) {
      request.mockRejectedValueOnce(error);
      const view = render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
      await screen.findByTestId(testId);
      view.unmount();
    }

    request.mockRejectedValueOnce(problem(409, "CONSENT_VERSION_STALE"));
    render(<ArticleReaderScreen me={me()} articleKey="test-usable" />);
    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(expect.stringContaining("/consents?next=")),
    );
  });
});

describe("LibraryScreen", () => {
  it("a guest sees how to get access, never an endless loading state", () => {
    const request = vi.spyOn(api, "request");
    render(<LibraryScreen me={me(false)} />);
    expect(screen.getByTestId("library-guest")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it("a referral is shown as such, not as a load error", async () => {
    vi.spyOn(api, "request").mockRejectedValue(problem(409, "PATHWAY_REFERRAL_ACTIVE"));
    render(<LibraryScreen me={me()} />);
    await screen.findByTestId("library-referral");
  });
});
