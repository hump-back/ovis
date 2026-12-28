import { describe, expect, it } from "bun:test";
import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { collieWorktrees, worktreeNames, WorktreeWords } from "./collieWords.ts";

/** A checkout of `repo`: its workspace ID, label, branch, and whether it is a linked worktree. */
type Checkout = [id: string, label: string, branch: string | null, linked?: boolean, repo?: string];

const roster = (checkouts: Checkout[]): Pick<SessionSnapshot, "panes" | "workspaces"> => ({
  workspaces: checkouts.map(([id, label, , linked = true, repo = "r"]) => ({ workspace_id: id, label, worktree: { is_linked_worktree: linked, repo_key: repo, repo_name: repo, checkout_path: `/${id}` } }) as WorkspaceInfo),
  panes: checkouts.map(([id]) => ({ pane_id: `${id}:p1`, workspace_id: id, tab_id: `${id}:t1` }) as HerdrPane),
});
const names = (checkouts: Checkout[], from = "main:p1"): Record<string, string> =>
  Object.fromEntries(worktreeNames(roster(checkouts), from, (id) => checkouts.find((checkout) => checkout[0] === id)?.[2] ?? null));
const MAIN: Checkout = ["main", "shop", "main", false];

describe("the names that lead to a worktree", () => {
  it("are its name and its branch, whole and as the sidebar shortens them", () => {
    expect(names([MAIN, ["w2", "worktree-brave-valley-7fc6", "feat/login-form"]])).toEqual({
      "worktree-brave-valley-7fc6": "w2", "brave-valley": "w2", "feat/login-form": "w2", "login-form": "w2",
    });
  });

  it("leave out a name that two of the project's checkouts go by, the repository's own among them", () => {
    expect(names([MAIN, ["w2", "api-v2", "feat/cache-1"], ["w3", "api-v2", "fix/cache-1"], ["w4", "shop", "fix-cart"]])).toEqual({
      "feat/cache-1": "w2", "fix/cache-1": "w3", "fix-cart": "w4",
    });
  });

  it("are of this project's worktrees only: no other repository, not the repository itself, not the one the Collie stands in", () => {
    const all: Checkout[] = [MAIN, ["w2", "fix-cart", null], ["w3", "fix-tax", null], ["x1", "fix-other", null, true, "s"], ["x2", "docs-site", "docs-main", false, "s"]];
    expect(names(all)).toEqual({ "fix-cart": "w2", "fix-tax": "w3" });
    expect(names(all, "w2:p1")).toEqual({ "fix-tax": "w3" });
    expect(collieWorktrees(roster(all), "w2:p1").map((workspace) => workspace.workspace_id)).toEqual(["w3"]);
    expect(names(all, "gone:p1")).toEqual({});
  });

  it("are never main or master, and none without a branch", () => {
    expect(names([["main", "shop", "trunk", false], ["w2", "fix-cart", "main"], ["w3", "fix-tax", "master"], ["w4", "fix-pay", null]])).toEqual({ "fix-cart": "w2", "fix-tax": "w3", "fix-pay": "w4" });
  });
});

describe("a name in a reply", () => {
  const words = new WorktreeWords(new Map([["fix-cart", "w2"], ["feat/fix-cart", "w2"], ["fix-cart-tests", "w3"], ["docs", "w4"], ["v2.1", "w5"], ["결제-수정", "w6"]]));
  const named = (text: string): string[] => words.split(text).flatMap((part) => typeof part === "string" ? [] : [`${part.name}=${part.id}`]);

  it("is found whole, the longest one first, and the text round it stays", () => {
    expect(words.split("Merged feat/fix-cart, then fix-cart-tests.")).toEqual(["Merged ", { name: "feat/fix-cart", id: "w2" }, ", then ", { name: "fix-cart-tests", id: "w3" }, "."]);
    expect(words.split("nothing here")).toEqual(["nothing here"]);
    expect(words.split("")).toEqual([""]);
    expect(named("fix-cart: done. (fix-cart) \"fix-cart\" fix-cart… fix-cart!")).toEqual(Array.from({ length: 5 }, () => "fix-cart=w2"));
  });

  it.each(["fix-carts", "prefix-cart", "fix-cart-2", "fix-cart_old", "src/fix-cart", "fix-cart/readme", "fix-cart.ts", "fix-cart:80", ".fix-cart", "@fix-cart", "--fix-cart", "#fix-cart", "Fix-Cart", "v2.10", "éfix-cart"])("is not a piece of a longer one: %s", (text) => {
    expect(named(text)).toEqual([]);
  });

  it("goes with an ending written straight after it, in Korean, Japanese and Chinese", () => {
    expect(words.split("fix-cart를 고쳤어요")).toEqual([{ name: "fix-cart", id: "w2" }, "를 고쳤어요"]);
    expect(named("fix-cartを直しました。已修复fix-cart。")).toEqual(["fix-cart=w2", "fix-cart=w2"]);
    // a name that ends in such a script goes on with it
    expect(named("결제-수정본")).toEqual([]);
    expect(named("결제-수정 끝")).toEqual(["결제-수정=w6"]);
  });

  it("that is an ordinary word counts only where the reply sets it apart", () => {
    expect(named("I read the docs first.")).toEqual([]);
    expect(words.whole("docs")).toBe("w4");
    expect(words.whole("the docs")).toBeUndefined();
    expect(words.whole("Docs")).toBeUndefined();
  });

  it("is looked for past a longer word that starts like it, also where its first character takes two code units", () => {
    const rare = new WorktreeWords(new Map([["𠮷-fix", "w1"]]));
    expect(rare.split("x𠮷-fix 𠮷-fix")).toEqual(["x𠮷-fix ", { name: "𠮷-fix", id: "w1" }]);
  });

  it("is read as text, not as a pattern", () => {
    const odd = new WorktreeWords(new Map([["a+b-(1)", "w1"], ["x.y", "w2"]]));
    expect(odd.split("a+b-(1) xzy x.y")).toEqual([{ name: "a+b-(1)", id: "w1" }, " xzy ", { name: "x.y", id: "w2" }]);
  });
});
