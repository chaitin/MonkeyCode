---
title: "Should your company self-host its AI workspace?"
seoTitle: "Should you self-host your AI workspace? Quote permissions, team handoffs, and operating costs"
summary: "A sales rep should be able to see the customer’s quoted price without seeing the company’s minimum selling price. Follow a renewal quote to see when self-hosting makes sense and when a hosted service is enough."
---

A sales manager asks an AI assistant, “Draft a renewal email offering this customer the same terms as last year.” Three files on the shared drive look relevant. One is this year’s standard price list. Another records the one-time discount approved for this customer last year. The third is the cost sheet Finance uses to calculate gross margins. The tricky part is making sure the draft draws only on information the rep can access, treats the discount as a one-time exception, and keeps internal costs out of the customer’s email.

Self-hosting an AI workspace can give you control over which data a task can use, which rules apply, and who’s accountable for the result. Moving the chat interface onto your network is only part of the job. If a hosted service already gives you that control, you can spare your team the work of running another system.

## Who can see the quote, and who can see the lowest price you’ll accept?

Sales, Finance, and an external partner can work in the same AI workspace without sharing the same knowledge base. Sales can use the standard price list. Finance can calculate gross margins. The partner should see only the final quote approved for release. Blocking access to the cost sheet does little good if the partner can still ask the assistant, “How much lower could they go?” and get an answer based on those figures.

Go beyond the admin demo. Have all three roles do the same task with a fictional quote. Check the AI’s reply, the sources it cites, and the attachment it generates for the email. Then revoke one account’s access to the project. Can that account still retrieve restricted information by asking a new question in an old conversation? Revoking access won’t recall files someone has already downloaded. You’ll need separate rules for sharing files externally.

## Can the next sales rep explain the price?

The previous rep knows that last year’s 15% discount was a one-time exception. A new colleague may assume it applies to every renewal. If the only record of that decision is in a private chat, hosting the chat on your own server won’t prevent the mistake. Put someone in charge of keeping shared records up to date. Include the effective date of the price list, which customer the exception covers, how long it applies, and who must approve it.

Here’s one way to tell whether your knowledge base helps. Hand the draft to another rep. Can they point to the version of the price list used in the email and flag the sentence that still needs approval? AI can draft the wording. The decision to promise a discount belongs to the person authorized to approve it.

## If you host the workspace yourself, does all your data stay on your network?

It depends. You can run the application and store the files on your servers, yet the AI may still send selected customer details to an external model when it drafts the email. A CRM connector may use a shared account with broader permissions than the rep has. Follow one renewal through the process. Which fields did the system read? Where did it send them? Whose account did it use? What did it log? For information that must stay on your network, consider using an internal model, removing sensitive details first, or handling that step without AI.

## When is self-hosting worth the work?

Sticking with a hosted service makes sense if your team mostly edits public material, the service meets your access and retention requirements, and nobody on your team can take on upgrades and recovery. Self-hosting may be worth it if quotes depend on internal systems every day, the workspace must respect existing project permissions, and your team can handle backups, updates, and incidents.

Try MonkeyAI with one sales team before moving everyone over. Run the same fictional renewals through your current process and the pilot. Measure the time from request to approval, count revisions caused by outdated prices, and check for any use of information the rep wasn’t allowed to see. A model’s price per call tells you only part of the cost. Add up model fees, compute costs, operations, and staff review time **for each approved quote that’s ready to send**.

If you’re comparing products, see [how to evaluate a self-hosted alternative to WorkBuddy](../workbuddy-self-hosted-alternative/). Before you install anything, have Sales and Finance mark up a sample quote together. Which fields can each person see? Which can they send to a customer? Which require a signature? That annotated quote will tell you more about your need for self-hosting than a feature checklist.
