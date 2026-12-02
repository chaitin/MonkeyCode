---
title: "An open-source alternative to WorkBuddy: put MonkeyAI to the support-ticket test"
seoTitle: "WorkBuddy open-source alternative: testing MonkeyAI on support tickets"
summary: "Use two fictional tickets to decide whether a shared rule, an integration, or a source-code change is the right reason to switch to MonkeyAI."
---

What would you change about your support workflow if you had the source code? If the answer is “stop asking customers questions they’ve already answered,” you might not need to touch the code at all. Writing the result into a field in a legacy ticket system is a different problem. Here’s how to tell those cases apart when evaluating MonkeyAI as an open-source alternative to WorkBuddy.

## Give two tickets the same rule

Make up two tickets. T-17 says “The spreadsheet export fails.” T-18 says “The spreadsheet export fails after the upgrade to 3.2.” Give the team one shared rule: keep the ticket ID, summarize the fault, and ask only for missing information. Generate a draft; don’t send it.

The T-17 draft should ask for the version. The T-18 draft should keep 3.2 and skip that question. Ask a colleague to repeat the exercise in a fresh conversation. If it only works for the person who wrote the prompt, check whether the colleague actually has the shared rule before changing any code.

## Change the rule, the integration, or the product?

For a formatting issue, put “ticket ID, summary, information needed” in a team rule or skill. If your old ticket system expects a version in a particular field, a mention in the draft won’t do. Connect a test queue with permission to write drafts only. Check that T-17 does not invent a version and that T-18 writes 3.2 to the right field.

If the product itself needs a change, open the release you intend to use in the [MonkeyAI source repository](https://github.com/chaitin/monkeycode). Identify the component, check its license and those of its dependencies, and name the person who will carry the change into the next release. Keep the version and both sample tickets with the patch.

## Make the next upgrade part of the decision

If a shared rule is enough, there’s no reason to maintain a fork. If code changes are essential, have someone other than the author replay the tickets, rehearse an upgrade, and roll it back. That’s a more useful handover than a checkbox labeled “customizable.”

If contracts must never reach an external model, start with the [self-hosted WorkBuddy alternative](../workbuddy-self-hosted-alternative/) instead. For a day-to-day office task, see [MonkeyAI vs WorkBuddy](../monkeyai-vs-workbuddy/).
