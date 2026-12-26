import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { fetchJiraTickets, verifyJiraCredentials } from "../src/changelog/jira.ts";
import type { ChangelogConfig } from "../src/changelog/types.ts";

const config: ChangelogConfig = {
  jiraBaseUrl: "https://myorg.atlassian.net",
  jiraApiEmail: "me@myorg.com",
  jiraApiToken: "token",
};

const fetchMock = vi.fn();

const issue = (key: string) => ({
  key,
  fields: { summary: "Basket", issuetype: { name: "Story" }, assignee: null },
});

/** Answers the search with `search` and the credentials check with the status `myself` */
function mockJira({ search, myself = 200 }: { search: object; myself?: number }) {
  fetchMock.mockImplementation(async (url: string) =>
    url.endsWith("/myself")
      ? { ok: myself === 200, status: myself }
      : { ok: true, status: 200, json: async () => search },
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchJiraTickets", () => {
  test("maps the issues of the search response", async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        issues: [
          {
            key: "PROJ-1",
            fields: {
              summary: "Basket",
              issuetype: { name: "Story" },
              assignee: { displayName: "Alice" },
            },
          },
        ],
      }),
    });

    const { tickets, unknownKeys } = await fetchJiraTickets(["PROJ-1"], config);

    expect(tickets.get("PROJ-1")).toEqual({
      key: "PROJ-1",
      summary: "Basket",
      type: "Story",
      assignee: "Alice",
    });
    expect(unknownKeys).toEqual([]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  test("reports the keys that Jira does not return as unknown", async () => {
    mockJira({ search: { issues: [issue("PROJ-1")] } });

    const { tickets, unknownKeys } = await fetchJiraTickets(["PROJ-1", "PROJ-99"], config);

    expect([...tickets.keys()]).toEqual(["PROJ-1"]);
    expect(unknownKeys).toEqual(["PROJ-99"]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("PROJ-99"));
  });

  test("reports all keys as unknown when Jira returns none and accepts the credentials", async () => {
    mockJira({ search: { issues: [] } });

    const { unknownKeys } = await fetchJiraTickets(["PROJ-98", "PROJ-99"], config);

    expect(unknownKeys).toEqual(["PROJ-98", "PROJ-99"]);
  });

  test("reports no unknown keys when Jira rejects the credentials", async () => {
    mockJira({ search: { issues: [] }, myself: 401 });

    const { unknownKeys } = await fetchJiraTickets(["PROJ-1", "PROJ-2"], config);

    expect(unknownKeys).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("Jira returned none of the 2 tickets"),
    );
  });

  test("reports no unknown keys when the search fails", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });

    const { unknownKeys } = await fetchJiraTickets(["PROJ-1"], config);

    expect(unknownKeys).toEqual([]);
  });

  test("reports no unknown keys when Jira returns only a part of the result", async () => {
    mockJira({ search: { issues: [issue("PROJ-1")], isLast: false } });

    const { unknownKeys } = await fetchJiraTickets(["PROJ-1", "PROJ-2"], config);

    expect(unknownKeys).toEqual([]);
  });
});

test("fetchJiraTickets names jvm-release init when credentials are missing", async () => {
  await fetchJiraTickets(["LEV-1"], { jiraBaseUrl: config.jiraBaseUrl });
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("jvm-release init"));
});

test("fetchJiraTickets names the CI variables when credentials are missing in CI", async () => {
  vi.stubEnv("CI", "true");
  try {
    await fetchJiraTickets(["PROJ-1"], { jiraBaseUrl: config.jiraBaseUrl });
  } finally {
    vi.unstubAllEnvs();
  }
  expect(console.warn).toHaveBeenCalledWith(
    expect.stringContaining("Set CHANGELOG_JIRA_API_EMAIL and CHANGELOG_JIRA_API_TOKEN"),
  );
  expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("jvm-release init"));
});

describe("verifyJiraCredentials", () => {
  test("calls /myself with Basic auth and returns true on success", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    expect(await verifyJiraCredentials(config)).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://myorg.atlassian.net/rest/api/2/myself",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: `Basic ${btoa("me@myorg.com:token")}` }),
      }),
    );
  });

  test("uses jiraApiHost when set", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    await verifyJiraCredentials({ ...config, jiraApiHost: "https://api.example.com/" });
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.example.com/rest/api/2/myself");
  });

  test("returns false on 401", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401 });
    expect(await verifyJiraCredentials(config)).toBe(false);
  });

  test("returns false when the request fails", async () => {
    fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
    expect(await verifyJiraCredentials(config)).toBe(false);
  });

  test("returns false without a request when credentials are missing", async () => {
    expect(await verifyJiraCredentials({ jiraBaseUrl: config.jiraBaseUrl })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
