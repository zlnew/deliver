# Will Deliver accept the work?

After installing Deliver, open a new Bash window. Run these blocks in order.
Use the same window so each step sees the same temporary database.
Only the important lines of output are shown.

## Agree on one check

Imagine a shop with two items. Their prices are 2 and 3. The total must be 5.
Write down that rule and approve it. The numbers below are the IDs Deliver
gives the plan, the rule and the check.

```bash
export PATH="$HOME/.local/bin:$PATH"
unset DELIVER_SERVER
export DELIVER_DB="$(mktemp -d)/shop.db" DELIVER_PROJECT=shop
deliver project create shop --name Shop
deliver spec create --title Checkout --content "Show the total"
deliver req add SPEC-001 --rev 1 --title Total --body "Add both prices"
deliver ac add REQ-001 --kind DETERMINISTIC --description "2 + 3 shows 5"
deliver spec approve SPEC-001 --rev 1 --confirm
```

```text
status: APPROVED
```

## Hand in work without proof

Create a task for that check. Send it out and take it yourself.
The string of 64 letters stands in for a fingerprint of the work.
In a real project you would use the file's SHA-256 hash.

```bash
deliver task create --spec SPEC-001 --rev 1 --title Total --risk low --criteria AC-001
deliver task ready TASK-001
deliver dispatch TASK-001
deliver task claim TASK-001
first=$(printf 'a%.0s' {1..64})
deliver task submit TASK-001 --artifact-uri urn:shop --artifact-hash "$first"
deliver task evaluate TASK-001
```

```text
decision: NEEDS_ATTENTION
```

## Add the missing proof

The check has no result yet. Ask for another try. This time, report that
the check passed for that exact version. Deliver checks the report.
It cannot tell whether you really ran the test.

```bash
deliver attention resolve ATN-001 --decision REQUEST_REVISION --comment "Add proof" --confirm
deliver task submit TASK-001 --artifact-uri urn:shop --artifact-hash "$first"
deliver attest TASK-001 --criterion AC-001 --artifact-hash "$first" --status PASS
```

```text
grant_key: GRT-001
task_state: DELIVERED
```

## Try to replace the work

Change the fingerprint. Deliver refuses to replace the accepted version.
The task is closed. The error below is the expected result.

```bash
changed=$(printf 'b%.0s' {1..64})
deliver task submit TASK-001 --artifact-uri urn:shop --artifact-hash "$changed" || test "$?" = 6
```

```text
error[INVALID_TRANSITION]: invalid state transition
```

Close the window to leave the example. Your usual database has not changed.
