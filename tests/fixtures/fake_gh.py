import json
import os
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")
args = sys.argv[1:]
log = os.environ.get("FAKE_GH_LOG")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(args) + "\n")
mode = os.environ.get("FAKE_GH_MODE", "ok")

if mode == "signed-out":
    print("You are not logged into any GitHub hosts. To log in, run: gh auth login", file=sys.stderr)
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

PR = {"number": 7, "title": "Dark mode", "state": "OPEN", "isDraft": False, "author": {"login": "me"}, "headRefName": "feature/dark",
      "baseRefName": "main", "createdAt": "2026-11-08T08:00:00Z", "updatedAt": "2026-11-08T09:00:00Z", "url": "https://github.com/me/app/pull/7",
      "reviewDecision": "REVIEW_REQUIRED", "additions": 3, "deletions": 1, "changedFiles": 1, "labels": [{"name": "ui"}],
      "statusCheckRollup": [{"conclusion": "SUCCESS"}, {"status": "IN_PROGRESS"}]}

if args[:2] == ["auth", "status"]:
    print("github.com\n  ✓ Logged in to github.com account me (keyring)")
elif args[:2] == ["repo", "view"] and "--json" in args:
    if mode == "no-remote":
        print("no git remotes found", file=sys.stderr)
        sys.exit(1)
    print(json.dumps({"nameWithOwner": "me/app", "url": "https://github.com/me/app", "defaultBranchRef": {"name": "main"}, "visibility": "PRIVATE", "isFork": False, "viewerPermission": "ADMIN", "description": "The app"}))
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
    print(json.dumps([PR]))
elif args[:2] == ["pr", "view"]:
    print(json.dumps({**PR, "body": "Adds **dark mode**.", "comments": [{"author": {"login": "me"}, "body": "Looks good", "createdAt": "2026-11-08T09:00:00Z"}],
                      "reviews": [], "commits": [{"oid": "abc1234", "messageHeadline": "dark mode", "authors": [{"login": "me"}], "committedDate": "2026-11-08T08:00:00Z"}],
                      "files": [{"path": "src/app.py", "additions": 3, "deletions": 1}], "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
                      "closed": False, "mergedAt": None, "mergedBy": None, "reviewRequests": [], "assignees": [], "isCrossRepository": False}))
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
