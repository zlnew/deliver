# Will NovaLit accept the work?

After installing NovaLit, open a new Bash window. Run these blocks in order.
Use the same window so each step sees the same temporary database.
Only the important lines of output are shown.

## Agree on one check

Imagine a shop with two items. Their prices are 2 and 3. The total must be 5.
Write down that rule and approve it. The numbers below are the IDs NovaLit
gives the plan, the rule and the check.

```bash
export PATH="$HOME/.local/bin:$PATH"
unset NOVALIT_SERVER
export NOVALIT_DB="$(mktemp -d)/shop.db" NOVALIT_PROJECT=shop
novalit project create shop --name Shop
novalit spec create --title Checkout --content "Show the total"
novalit req add SPEC-001 --rev 1 --title Total --body "Add both prices"
novalit ac add REQ-001 --description "2 + 3 shows 5"
novalit spec approve SPEC-001 --rev 1 --confirm
```

```text
status: APPROVED
```

## Hand in work without proof

Create a task for that check.
The string of 64 letters stands in for a fingerprint of the work.
In a real project you would use the file's SHA-256 hash.

```bash
novalit task create --spec SPEC-001 --rev 1 --title Total --criteria AC-001
first=$(printf 'a%.0s' {1..64})
novalit task submit TASK-001 --artifact-uri urn:shop --artifact-hash "$first"
```

```text
state: OPEN
```

Look up the task before sending proof.

```bash
novalit task show TASK-001
```

```text
state: OPEN
```

## Add the missing proof

Send the result with its light. Light is what you really saw, here the output of
the check. A PASS needs it. In real work, look for secrets first: the copy stays
with the result. NovaLit cannot tell whether you really ran the check.

```bash
printf '%s\n' "$((2 + 3))" | novalit attest TASK-001 --criterion AC-001 --artifact-hash "$first" --status PASS --light -
```

```text
grant_key: GRT-001
task_state: DELIVERED
```

## Try to replace the work

Change the fingerprint. NovaLit refuses to replace the accepted version.
The task is closed. The error below is the expected result.

```bash
changed=$(printf 'b%.0s' {1..64})
novalit task submit TASK-001 --artifact-uri urn:shop --artifact-hash "$changed" || test "$?" = 6
```

```text
error[INVALID_TRANSITION]: invalid state transition
```

## See what is proven

```bash
novalit spec show SPEC-001
```

```text
REQ-001 proven Total
  AC-001 proven 2 + 3 shows 5
```

Look at the light again. It is the number that your check printed.

```bash
novalit light ATT-001
```

```text
5
```

Close the window to leave the example. Your usual database has not changed.
