---
name: fixing-bugs
description: Use when something is broken, such as a bug report, an error message, a failing test or behaviour that is not as expected. Reproduce it first, find the cause, then fix it with a test that failed before.
---

# Fixing a bug

A fix for a bug you have not seen happen is a guess, and you cannot tell whether it worked.

## 1. Reproduce it

- Collect the exact error text, the input, the version and the steps. Read the whole stack trace.
- Make it happen with the smallest command, request or test you can.
- If it does not happen, compare what differs: data, settings, versions, time zone, order, load. Do not start fixing. Say what you tried and which detail is missing.

## 2. Find the cause

- Follow the wrong value back to where it first became wrong. The line that throws is often not the line at fault.
- Write down one explanation at a time and the observation that would disprove it. Then look.
- If it used to work, `git log -- <path>` and `git bisect` find the change that broke it.
- You have the cause when you can say why it fails here and why it works elsewhere.

## 3. Write the failing test

Turn the reproduction into an automated test. Run it and check that it fails with the reported symptom, not with a typo in the test. If a test is not practical, keep the exact manual steps and say so.

## 4. Fix the cause

- Make the smallest change that removes the cause. Hiding the symptom with a retry, a catch or a null check moves the bug somewhere else.
- Change one thing at a time. Take back attempts that did not help before trying the next.
- Search for the same mistake in similar code. Fix it if it is the same bug, otherwise mention it.

## 5. Prove it

Run the new test, then the whole suite, then the original steps. Report the cause in a sentence or two, the fix, and how each was checked.

After three failed fixes, stop changing code. The explanation is wrong: go back to step 2 once and question what you took for granted. If that gives no new explanation, hand over what you know, what you ruled out and the exact output.
