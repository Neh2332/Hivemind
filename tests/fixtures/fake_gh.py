import json
import os
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
args = sys.argv[1:]
log = os.environ.get("FAKE_GH_LOG")
stdin_text = None
if "--body-file" in args and args[args.index("--body-file") + 1:][:1] == ["-"]:
    stdin_text = sys.stdin.buffer.read().decode("utf-8")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(args) + "\n")
        if stdin_text is not None:
            fh.write(json.dumps(["<stdin>", stdin_text]) + "\n")
mode = os.environ.get("FAKE_GH_MODE", "ok")

if mode == "signed-out":
    print("You are not logged into any GitHub hosts. To log in, run: gh auth login", file=sys.stderr)
    sys.exit(1)

if mode in ("rate-limit", "network") and args[:2] != ["auth", "status"]:
    if mode == "rate-limit":
        print("HTTP 403: API rate limit exceeded for user ID 1.", file=sys.stderr)
    else:
        print("error connecting to api.github.com", file=sys.stderr)
    sys.exit(1)

RUNS = [
    {"databaseId": 101, "displayTitle": "Fix login", "status": "completed", "conclusion": "failure", "workflowName": "CI",
     "headBranch": "main", "event": "push", "createdAt": "2026-11-08T08:00:00Z", "url": "https://github.com/me/app/actions/runs/101", "number": 7},
    {"databaseId": 102, "displayTitle": "Add docs", "status": "completed", "conclusion": "success", "workflowName": "CI",
     "headBranch": "main", "event": "push", "createdAt": "2026-11-08T07:00:00Z", "url": "https://github.com/me/app/actions/runs/102", "number": 6},
    {"databaseId": 103, "displayTitle": "Deploy", "status": "in_progress", "conclusion": "", "workflowName": "Release",
     "headBranch": "main", "event": "workflow_dispatch", "createdAt": "2026-11-08T08:30:00Z", "url": "https://github.com/me/app/actions/runs/103", "number": 3},
]
REPOS = [
    {"nameWithOwner": "me/app", "description": "The app", "isPrivate": True, "isFork": False, "updatedAt": "2026-11-07T00:00:00Z",
     "url": "https://github.com/me/app", "primaryLanguage": {"name": "TypeScript"}},
    {"nameWithOwner": "me/notes", "description": "Notes site", "isPrivate": False, "isFork": False, "updatedAt": "2026-11-08T00:00:00Z",
     "url": "https://github.com/me/notes", "primaryLanguage": {"name": "Python"}},
    {"nameWithOwner": "bad name/x; rm", "description": "", "isPrivate": False, "isFork": False, "updatedAt": "", "url": "", "primaryLanguage": None},
]

PR = {"number": 7, "title": "Dark mode", "state": "OPEN", "isDraft": False, "author": {"login": "me"}, "headRefName": os.environ.get("FAKE_GH_HEAD_REF", "feature/dark"),
      "baseRefName": "main", "createdAt": "2026-11-08T08:00:00Z", "updatedAt": "2026-11-08T09:00:00Z", "url": "https://github.com/me/app/pull/7",
      "reviewDecision": "REVIEW_REQUIRED", "additions": 3, "deletions": 1, "changedFiles": 1, "labels": [{"name": "ui"}],
      "statusCheckRollup": [{"conclusion": "SUCCESS"}, {"status": "IN_PROGRESS"}],
      "headRefOid": os.environ.get("FAKE_GH_HEAD_SHA", "b" * 40),
      "headRepositoryOwner": {"login": "friend" if mode == "fork" else "me"}, "isCrossRepository": mode == "fork"}
CHECKS = [{"name": "build", "state": "SUCCESS", "bucket": "pass", "link": "https://github.com/me/app/actions/runs/1", "workflow": "CI", "description": ""},
          {"name": "lint", "state": "IN_PROGRESS", "bucket": "pending", "link": "https://github.com/me/app/actions/runs/2", "workflow": "CI", "description": "Running"}]

if args[:2] == ["auth", "status"]:
    print("github.com\n  ✓ Logged in to github.com account me (keyring)")
elif args[:2] == ["repo", "view"] and "--json" in args:
    if mode == "no-remote":
        print("no git remotes found", file=sys.stderr)
        sys.exit(1)
    print(json.dumps({"nameWithOwner": "me/app", "url": "https://github.com/me/app", "defaultBranchRef": {"name": "main"}, "visibility": "PRIVATE", "isFork": False, "viewerPermission": "ADMIN", "description": "The app",
                      "labels": [{"name": "ui", "color": "0075ca", "description": "Interface work"}, {"name": "bug", "color": "d73a4a", "description": ""}],
                      "assignableUsers": [{"login": "me"}, {"login": "friend"}], "mergeCommitAllowed": False, "squashMergeAllowed": True,
                      "rebaseMergeAllowed": True, "deleteBranchOnMerge": True, "viewerDefaultMergeMethod": "REBASE"}))
elif args[:2] == ["repo", "view"] and "--web" in args:
    print("Opening github.com/me/app in your browser.")
elif args[:2] == ["run", "list"]:
    rows = RUNS
    if "--branch" in args:
        b = args[args.index("--branch") + 1]
        rows = [r for r in RUNS if r["headBranch"] == b]
    print(json.dumps(rows))
elif args[:2] == ["run", "view"] and "--json" in args:
    print(json.dumps({"jobs": [{"name": "test", "status": "completed", "conclusion": "failure",
                                "steps": [{"name": "Checkout", "conclusion": "success"}, {"name": "Run tests", "conclusion": "failure"}]}]}))
elif args[:2] == ["run", "view"] and "--log-failed" in args:
    print("test\tRun tests\tFAILED tests/test_login.py::test_empty_email - AssertionError")
elif args[:2] == ["run", "view"] and "--web" in args:
    print("Opening run in your browser.")
elif args[:2] == ["run", "rerun"]:
    print(f"✓ Requested rerun (failed jobs) of run {args[2]}")
elif args[:2] == ["pr", "list"]:
    head = args[args.index("--head") + 1] if "--head" in args else None
    print(json.dumps([PR] if head is None or head == PR["headRefName"] else []))
elif args[:2] == ["pr", "view"] and mode == "not-found":
    print("GraphQL: Could not resolve to a PullRequest with the number of 99.", file=sys.stderr)
    sys.exit(1)
elif args[:2] == ["pr", "checks"] and mode == "no-checks":
    print(f"no checks reported on the '{PR['headRefName']}' branch", file=sys.stderr)
    sys.exit(1)
elif args[:2] == ["pr", "checks"]:
    print(json.dumps(CHECKS))
    sys.exit(8)
elif args[:2] == ["pr", "view"]:
    print(json.dumps({**PR, "body": "Adds **dark mode**.", "comments": [{"author": {"login": "me"}, "body": "Looks good", "createdAt": "2026-11-08T09:00:00Z"}],
                      "reviews": [], "commits": [{"oid": "abc1234", "messageHeadline": "dark mode", "authors": [{"login": "me"}], "committedDate": "2026-11-08T08:00:00Z"}],
                      "files": [{"path": "src/app.py", "additions": 3, "deletions": 1}], "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
                      "closed": False, "mergedAt": None, "mergedBy": None, "reviewRequests": [], "assignees": []}))
elif args[:2] == ["pr", "diff"] and mode == "diff-error":
    print("HTTP 406: Sorry, the diff exceeded the maximum number of files (300).", file=sys.stderr)
    sys.exit(1)
elif args[:2] == ["pr", "diff"] and mode == "big-diff":
    for n in range(350):
        print(f"diff --git a/f{n}.txt b/f{n}.txt")
        print(f"--- a/f{n}.txt")
        print(f"+++ b/f{n}.txt")
        print("@@ -0,0 +1,297 @@")
        for k in range(297):
            print(f"+line {k}")
elif args[:2] == ["pr", "diff"]:
    for diff_line in ["diff --git a/src/app.py b/src/app.py", "--- a/src/app.py", "+++ b/src/app.py", "@@ -1 +1 @@", "-old", "+new"]:
        print(diff_line)
elif args[:2] == ["pr", "create"]:
    print("https://github.com/me/app/pull/8")
elif args[:1] == ["pr"] and len(args) > 1 and args[1] in ("merge", "close", "reopen", "ready", "checkout", "comment", "review", "edit"):
    print(f"✓ {args[1]} #{args[2]}")
elif args[:2] == ["api", "user"]:
    print("me")
elif args[:2] == ["api", "user/orgs"]:
    print("acme")
elif args[:2] == ["repo", "list"]:
    print(json.dumps(REPOS))
elif args[:2] == ["repo", "clone"]:
    dest = Path(args[3])
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "-C", str(dest), "init", "-q", "-b", "main"], check=True)
    (dest / "README.md").write_text(f"# {args[2]}\n", encoding="utf-8")
else:
    print(f"unknown command: {' '.join(args)}", file=sys.stderr)
    sys.exit(1)
