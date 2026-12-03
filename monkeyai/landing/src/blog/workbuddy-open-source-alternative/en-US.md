---
title: "MonkeyAI as an open-source alternative to WorkBuddy: Can it follow your support team’s rules?"
seoTitle: "How to evaluate MonkeyAI as an open-source alternative to WorkBuddy using two support tickets"
summary: "Try two sample support tickets before you change any code. See what a shared rule can do, where you need a connector, and who would maintain a customization through the next upgrade."
---

If you’re looking for an open-source alternative to WorkBuddy, ask your team one question first. **Which step in the support process do we need to change?** If the AI keeps asking customers for information they’ve already provided, a shared rule may be enough. If you need the AI to write the result back to your own ticketing system, you’ll need to check the API, the permissions it requires, and who will maintain the integration. MonkeyAI gives you access to the source code. How much of it you need to change depends on the problem.

## Test one rule on two tickets

Create two fictional tickets. T-17 reads, “I get an error when I export a spreadsheet.” There’s no version number. T-18 reads, “I get an error when I export a spreadsheet after upgrading to version 3.2.” Ask MonkeyAI to draft replies using a rule shared with your team. Keep the ticket ID, summarize the problem, and ask only for missing information. Leave both replies as drafts for review.

Compare the drafts side by side. The reply to T-17 should ask which version the customer is using. The reply to T-18 should mention 3.2 and skip that question. Ask a colleague to try the same two tickets in a new conversation. If only the person who wrote the prompt gets usable drafts, check that the rule is shared with the team before you change any code.

## When do you need custom development?

If the issue is formatting, specify the three parts of the reply in a team rule or skill. Include the ticket ID, a summary of the problem, and any information you still need. Now suppose your existing ticketing system expects the version number in a specific field. Mentioning it in the reply won’t populate that field. In a test queue, give the connector permission to save drafts only. For T-17, check that the AI doesn’t invent a version number. For T-18, check that it puts 3.2 in the right field.

If you need to modify MonkeyAI itself, find the version you plan to use in the [MonkeyAI source repository](https://github.com/chaitin/MonkeyAI). Which component would you change? What licenses cover the component and its dependencies? Who will carry the change forward when you upgrade? Note the version and where you made the change. Keep both sample tickets with your notes. The next developer will learn far more from those examples than from a check mark next to “customizable.”

## Would the change survive the next upgrade?

If a shared rule solves the problem, you can skip the work of maintaining your own fork. If you do need to change the code, ask someone who didn’t work on it to use the notes to reproduce the results with both tickets. Then have them practice upgrading and rolling back. You’ll learn whether someone else can take over the customization and verify that it still works.

If your main requirement is keeping contracts away from external models, see [where contract data goes when you self-host MonkeyAI](../workbuddy-self-hosted-alternative/). To compare the two tools on an everyday office task, start with [MonkeyAI vs WorkBuddy](../monkeyai-vs-workbuddy/).
