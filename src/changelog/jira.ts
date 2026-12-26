import type { JiraTicket, ChangelogConfig } from "./types.ts";
import { isCI } from "../ci.ts";
import { ENV_VARS } from "../config.ts";

/**
 * Checks the Jira credentials with `GET /rest/api/2/myself`, which Jira Cloud and Data Center
 * both serve. Returns `false` if credentials are missing, rejected or Jira is unreachable.
 */
export async function verifyJiraCredentials(config: ChangelogConfig): Promise<boolean> {
  const host = config.jiraApiHost ?? config.jiraBaseUrl;
  const email = config.jiraApiEmail;
  const token = config.jiraApiToken;

  if (!host || !email || !token) return false;

  try {
    const response = await fetch(`${host.replace(/\/$/, "")}/rest/api/2/myself`, {
      headers: {
        Authorization: `Basic ${btoa(`${email}:${token}`)}`,
        Accept: "application/json",
      },
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Fetches ticket metadata from Jira via bulk JQL search.
 *
 * `unknownKeys` are the keys that do not exist in Jira or that the user cannot see. A key is only
 * unknown if Jira answered the search in full and accepts the credentials. If credentials are
 * missing or the API fails, the keys are in neither result, so that an outage does not hide tickets.
 */
export async function fetchJiraTickets(
  ticketKeys: string[],
  config: ChangelogConfig,
): Promise<{ tickets: Map<string, JiraTicket>; unknownKeys: string[] }> {
  const tickets = new Map<string, JiraTicket>();

  if (ticketKeys.length === 0) return { tickets, unknownKeys: [] };

  const host = config.jiraApiHost ?? config.jiraBaseUrl;
  const email = config.jiraApiEmail;
  const token = config.jiraApiToken;

  if (!host || !email || !token) {
    // `init` asks questions, so a CI job sets the environment variables instead
    const setup = isCI()
      ? `Set ${ENV_VARS.jiraApiEmail} and ${ENV_VARS.jiraApiToken} in the CI variables.`
      : "Run `jvm-release init` to set them up.";
    console.warn(
      `⚠️  Jira credentials not configured. Falling back to raw commit summaries. ${setup}`,
    );
    return { tickets, unknownKeys: [] };
  }

  // Jira JQL has a limit on query length, batch in groups of 50
  const batches: string[][] = [];
  for (let i = 0; i < ticketKeys.length; i += 50) {
    batches.push(ticketKeys.slice(i, i + 50));
  }

  const missingKeys: string[] = [];

  for (const batch of batches) {
    const jql = `key IN (${batch.join(",")})`;
    const baseHost = host.replace(/\/$/, "");

    // Jira Cloud: enhanced search at /rest/api/3/search/jql (the old /search is removed, returns 410)
    // Jira Data Center / Server: classic search at /rest/api/2/search
    const endpoints = [`${baseHost}/rest/api/3/search/jql`, `${baseHost}/rest/api/2/search`];

    const fetchBatch = async (apiUrl: string): Promise<Response> => {
      return fetch(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${email}:${token}`)}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          jql,
          fields: ["summary", "issuetype", "assignee"],
          maxResults: batch.length,
        }),
      });
    };

    try {
      let response = await fetchBatch(endpoints[0]!);

      // Fall back to the classic endpoint if enhanced search is unavailable
      if ([404, 405, 410].includes(response.status)) {
        response = await fetchBatch(endpoints[1]!);
      }

      if (!response.ok) {
        console.warn(`⚠️  Jira API returned ${response.status}. Falling back to raw ticket IDs.`);
        continue;
      }

      const data = (await response.json()) as {
        issues: Array<{
          key: string;
          fields: {
            summary: string;
            issuetype: { name: string };
            assignee: { displayName: string } | null;
          };
        }>;
        /** `false` if Jira Cloud split the result into pages */
        isLast?: boolean;
      };

      for (const issue of data.issues) {
        tickets.set(issue.key, {
          key: issue.key,
          summary: issue.fields.summary,
          type: issue.fields.issuetype.name,
          assignee: issue.fields.assignee?.displayName ?? null,
        });
      }

      if (data.isLast !== false) {
        missingKeys.push(...batch.filter((key) => !tickets.has(key)));
      }
    } catch (error) {
      console.warn(
        `⚠️  Failed to fetch Jira tickets: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Jira Cloud answers a search with bad credentials as anonymous: 200 OK and no issues
  if (missingKeys.length > 0 && (await verifyJiraCredentials(config))) {
    console.warn(
      `⚠️  Jira does not know ${missingKeys.join(", ")}. Handled like commits without a ticket. Check for typos and project access.`,
    );
    return { tickets, unknownKeys: missingKeys };
  }

  if (tickets.size === 0) {
    console.warn(
      `⚠️  Jira returned none of the ${ticketKeys.length} tickets. Check the Jira API email, token and project access.`,
    );
  }

  return { tickets, unknownKeys: [] };
}
