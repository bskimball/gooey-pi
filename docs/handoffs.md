# Handoffs in Apex

A handoff sends a reviewed assignment to an existing Pi session without moving your conversation. Start in a saved, top-level session in a project you've explicitly granted to Apex. For example, use the Work project where you already read Teams and email.

## Send to a project

1. Type a brief in the composer, or select part of a draft. Choose **+ → Hand off to…**. The dialog copies only that text. It doesn't attach the transcript, files, terminal selection, or original email.
2. Search by project and session. Check the destination and add only the context the recipient needs. You can include a source label, deadline, and expected deliverable.
3. Choose **Queue** for a busy session, or **Steer now** to guide its current run. A saved or idle target starts work when you send. A session waiting on a human decision is unavailable until you resolve it.
4. Select **Review handoff**. Check the exact brief and destination, then send. Cancel to keep the original draft. Review is required even if an agent proposed the assignment.

You can also start the review by submitting one of these in the composer:

```text
/handoff Verify the revised forecast assumptions by Thursday.
@Finance / Forecast model: Check the revised assumptions and report the variance.
@Chief of Staff: Coordinate a launch update from the mobile and infrastructure teams.
```

A project address uses spaces around `/` and a colon before the task. If there are several matches, choose the right session before approving. A normal `@session` reference still stays within the current project.

## Coordinate multiple projects

Choose **Chief of Staff** when you need help finding owners or splitting work. This is the global Chief in Activity, not the Chief of a single Space. The global Chief already has access to authorized project sessions. Giving it a brief does not grant Teams or email access to recipients.

The Chief proposes a separate handoff for each destination. Review, edit, or dismiss each proposal. While an incoming Chief handoff is active, Apex requires reviewed routes instead of direct agent session sends, steering, starts, or stops by that Chief. Close the assignment if you no longer need it.

Open **Activity → Handoffs** to see assignments across projects, filter what needs action, or open a source or destination. Delivery means the recipient accepted the message, not that the work is complete. Progress and results come from explicit reports by the receiving session. When a result is ready, review it and choose **Return reply**. For routed work, send the results back to the Chief first, then review its consolidated reply for Work.

## Privacy and recovery

- The destination receives your reviewed fields and signed routing information. Text you paste into a field is shared, so remove sensitive details before approval. Nothing posts to Teams or sends email.
- Handoffs don't give ordinary agents a cross-project directory. Existing project permissions, third-party tools, and separate integrations such as pi-intercom are unchanged.
- Apex stores briefs, endpoints, progress, and replies in `handoffs.json` in its local user-data folder. Closing a card keeps the record but doesn't stop a running session. The ledger is bounded to 1,000 records and 8 MiB. It doesn't automatically delete older work.
- If delivery is interrupted, check the recipient before sending again. Apex won't automatically replay an uncertain delivery.
