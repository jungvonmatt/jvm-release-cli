import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { generateChangelog } from "../src/changelog/index.ts";
import type { ChangelogConfig, CommitLog } from "../src/changelog/types.ts";

const mocks = vi.hoisted(() => ({ getGitLog: vi.fn() }));

vi.mock("../src/changelog/git-log.ts", () => ({ getGitLog: mocks.getGitLog }));

const config: ChangelogConfig = {
  jiraBaseUrl: "https://myorg.atlassian.net",
  jiraApiEmail: "me@myorg.com",
  jiraApiToken: "token",
  pullRequests: false,
};

const commit = (hash: string, subject: string, parents: string[] = []): CommitLog => ({
  hash,
  parents,
  date: "2025-01-01",
  subject,
  body: "",
  authorName: "Alice",
  authorEmail: "alice@example.com",
});

const fetchMock = vi.fn();

beforeEach(() => {
  mocks.getGitLog.mockResolvedValue([
    commit("bbb", "PROJ-99 Update deps", ["aaa"]),
    commit("aaa", "PROJ-1 Add the basket"),
  ]);
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("lists the commit of a ticket that Jira does not know under Other Commits", async () => {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      issues: [
        {
          key: "PROJ-1",
          fields: { summary: "Basket", issuetype: { name: "Story" }, assignee: null },
        },
      ],
    }),
  });

  expect(await generateChangelog("v1..HEAD", config)).toBe(
    [
      "## Story\n",
      "- [PROJ-1](https://myorg.atlassian.net/browse/PROJ-1) Basket",
      "\n## Other Commits\n",
      "- PROJ-99 Update deps (bbb)",
    ].join("\n"),
  );
});

test("keeps all tickets in the Tickets section when Jira is unreachable", async () => {
  fetchMock.mockRejectedValue(new Error("fetch failed"));

  const result = await generateChangelog("v1..HEAD", config);

  expect(result).toContain("## Tickets");
  expect(result).toContain("[PROJ-99]");
  expect(result).not.toContain("Other Commits");
});
