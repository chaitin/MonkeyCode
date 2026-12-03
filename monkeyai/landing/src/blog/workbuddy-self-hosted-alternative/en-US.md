---
title: "A self-hosted alternative to WorkBuddy: Where does your contract data go?"
seoTitle: "How to test a self-hosted MonkeyAI deployment with a sample contract"
summary: "When you run MonkeyAI on your own network, what can still leave it? Use a sample purchase contract to check file storage, model requests, tool calls, and what happens when you go offline."
---

Suppose your company can’t send purchase contracts to an external model. As you evaluate MonkeyAI as a self-hosted alternative to WorkBuddy, ask who receives the contract or excerpts from it when you request a summary. You can run MonkeyAI on your own servers, and an external model or tool may still receive some of the content. **Self-hosting the service, keeping data on your network, and working offline are three separate requirements.**

## Trace a sample contract from upload to answer

Create a fictional two-page purchase contract numbered PO-DEMO-27. On page two, write “Payment is due within 30 days of acceptance.” Leave out the acceptance date. Ask MonkeyAI, “Draft a reply that quotes the payment terms and cites the page. What’s the latest date we can pay? If you can’t calculate it, tell me what’s missing.” The draft should cite page two, make clear that the 30 days start at acceptance, and flag the missing acceptance date. Any specific calendar date would be a guess. The sample contract is all you need. You can leave permissions to send email and write to business systems turned off.

| What to check | What to record |
| --- | --- |
| File storage | Where are the original file, the extracted text, and the backups stored? Which accounts can read each of them? |
| Model inference | Which model endpoint handled the request? Did it receive just the question, an excerpt from the contract, or the entire attachment? Include any OCR or embedding services you used. |
| Tool calls | Turn off connectors you don’t need. Enable the ones you need as you go. For each call, record where it went and which fields it sent. A correct answer alone can’t tell you whether any data left the network. |
| Logs and recovery | Do the logs contain any contract text? Who can read them? When you restore a backup in an isolated environment, do the same access restrictions still apply? |

## Can you still do the work offline?

Ask your operations team to run the same task twice with the same contract in an approved test environment. For the first run, use the configuration you plan to deploy. Compare the configured endpoints with the actual requests and outbound network logs. For the second run, have the team temporarily disable external network access in that environment and repeat the task. If the model runs externally, a clear “service unavailable” message with no attempt to reroute the request is a reasonable outcome. **You still haven’t shown that the task works offline.** If offline processing is a purchasing requirement, the local system must produce a draft that cites the payment terms and their source while it’s disconnected.

Now ask the same question from a test account that lacks access to the contract. Check that the answer reveals neither the original text nor an excerpt. In one test record, include the results for both accounts, the model used, the external services involved, and anything you couldn’t verify. The results apply only to this task under this configuration. Repeat the checks whenever you change the model or add a connector.

Ready to try it? See [how to self-host MonkeyAI](../../#deployment). For a closer look at customizing workflows, see [how to test MonkeyAI with two support tickets](../workbuddy-open-source-alternative/). For help choosing between the products, start with [MonkeyAI vs WorkBuddy](../monkeyai-vs-workbuddy/).
