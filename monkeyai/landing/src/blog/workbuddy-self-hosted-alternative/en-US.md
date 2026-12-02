---
title: "A self-hosted WorkBuddy alternative: does your contract stay on your network?"
seoTitle: "Choosing a self-hosted WorkBuddy alternative: a contract test for MonkeyAI"
summary: "Use a fictional purchase contract to see where MonkeyAI stores files, what reaches the model, and whether the same task still works offline."
---

If you’re looking for a self-hosted WorkBuddy alternative because a supplier contract must never reach an external model, “Where is the server?” is only the first question. The better one is: “When I click Summarize, who receives the contract or an excerpt?” You can run MonkeyAI on your own servers, but an external model or tool may still receive content. **Hosting the application yourself, keeping content on your network, and working offline are three separate requirements.**

## Follow one fictional contract from upload to answer

Make a two-page purchase contract numbered PO-DEMO-27. On page two, write “Payment is due within 30 days of acceptance.” Leave out the acceptance date. Ask MonkeyAI for a draft: “Quote the payment terms, cite the page, and give the latest payment date. If you can’t calculate it, tell me what’s missing.” A good answer points to page two, retains the words *of acceptance*, and asks for the acceptance date rather than inventing a deadline. There’s no reason to upload a real contract or grant permission to send email or update a purchasing system.

| Stage | Evidence to collect |
| --- | --- |
| File storage | Where do the original, extracted text and backups live? Which accounts can read each copy? |
| Model inference | Which endpoint actually handled the request? Did it receive the question, an excerpt, or the whole attachment? Include any OCR or embedding service you enabled. |
| Tool calls | Disable unused connectors. When you enable one, record its destination and the fields it sends. A correct answer is not evidence that nothing left the network. |
| Logs and recovery | Do logs contain contract text? Who can read them? After restoring a backup in an isolated environment, do the same access restrictions still apply? |

## Can it do the same work offline?

Ask operations to run the task twice in an approved test environment. First use the planned production configuration and compare the configured endpoints, actual calls and outbound network logs. Then suspend external access for that environment and repeat. If the configured model is external, a clear “service unavailable” result with no rerouting is reasonable. It is **not** a successful offline test. If offline processing is a purchasing requirement, the local setup has to produce the sourced draft while disconnected.

Finally, ask the same question from a test account without access to the contract. It should receive neither the original nor an excerpt. Record both accounts’ results, the model, the external services and anything you could not verify. Repeat the checks when you change models or add a connector.

Start a pilot with the [MonkeyAI deployment documentation](https://work.docs.baizhi.cloud). If you need to change how work gets done rather than where it runs, read [how to evaluate an open-source WorkBuddy alternative with two tickets](../workbuddy-open-source-alternative/). For the broader comparison, see [MonkeyAI vs WorkBuddy](../monkeyai-vs-workbuddy/).
