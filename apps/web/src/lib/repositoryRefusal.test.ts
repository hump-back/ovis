// What a person reads when Ovis finds no pull request or changes in a folder: the folder's own reason (#7535).
import { expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { pullRequestErrorMessage } from "./pullRequest.ts";
import { diffErrorMessage } from "./repoDiff.ts";

const t = (key: string) => key;
const refused = (code: string) => new ApiError("/api/x", 409, "the server's words", code);

it("tells how to have git trust another account's repository, and does not speak of the GitHub CLI", () => {
  for (const said of [diffErrorMessage(t, refused("repository_not_trusted")), pullRequestErrorMessage(t, refused("repository_not_trusted"), "Desk")]) {
    expect(said).toContain("git config --global --add safe.directory");
    expect(said).not.toContain("gh");
  }
  expect(pullRequestErrorMessage(t, refused("repository_not_trusted"), "Desk")).toStartWith("[Desk] ");
});
