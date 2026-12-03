<p align="center">
  <img src="./monkeyai/landing/public/monkeyai-logo.png" alt="MonkeyAI logo" width="112" />
</p>

# MonkeyAI

[简体中文](./README.zh-CN.md)

**An open-source AI workspace for teams, with enterprise-grade administration.**

Describe what you need in your own words. AI completes your office, coding, and design tasks and delivers finished work. Share resources across your team, manage access and usage centrally, and deploy MonkeyAI on your own infrastructure.

[Official website](https://work.baizhi.cloud/en/) · [Download the client](https://work.baizhi.cloud/en/#clients) · [Try the demo](#try-the-demo) · [Self-host MonkeyAI](#self-host-monkeyai) · [Community](#community-and-support)

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](./LICENSE)

## What MonkeyAI can deliver in office work, coding, and design

You can do all three in one workspace. Give MonkeyAI the relevant materials, explain your goal, and say what you want it to deliver. It carries out the task and organizes the results.

<table>
  <thead>
    <tr><th scope="col" width="35%">Preview</th><th scope="col">Use case</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-office.webp" alt="AI chat alongside a spreadsheet and a presentation editor" width="280" /></td>
      <td>
        <strong>Office work: hand off everyday tasks to AI</strong>
        <p>Build slide decks, write documents, work with spreadsheets, and organize files. Turn scattered materials into a clear, finished deliverable.</p>
        <p><em>Example:</em> Use these materials to prepare a briefing in PowerPoint and summarize the key figures from the spreadsheet.</p>
      </td>
    </tr>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-coding.webp" alt="AI chat alongside a code editor and a terminal" width="280" /></td>
      <td>
        <strong>Coding: turn requirements into working code</strong>
        <p>Let AI help design the architecture, write code, and fix issues so you can focus on the engineering decisions that matter most.</p>
        <p><em>Example:</em> Implement the feature described in this spec, add tests, and fix any issues you find when you run the code.</p>
      </td>
    </tr>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-design.webp" alt="AI chat alongside graphic design and video creation tools" width="280" /></td>
      <td>
        <strong>Design: bring your ideas to life</strong>
        <p>Create posters and graphics, design interactions, or produce microdramas. Take your ideas beyond words.</p>
        <p><em>Example:</em> Use the event theme to design a poster and a matching page.</p>
      </td>
    </tr>
  </tbody>
</table>

## Enterprise-grade controls that keep teamwork on track

Use the web admin console to manage shared AI resources, access, and usage in one place.

| Capability | What your team can do |
| --- | --- |
| Resource sharing | Share AI models, knowledge bases, skills, experts, MCP connectors, and rules so team members can reuse them. |
| Usage and billing | Track resource usage and manage billing. |
| Access control and auditing | Control who can access each resource. Record and audit how it’s used. |
| Team usage reporting | Use team-wide usage data to decide where to allocate resources. |

You can use your team’s own model services in MonkeyAI and connect business tools through MCP. Tailor your workflows with knowledge bases, skills, experts, and rules.

## Self-host MonkeyAI

**Before you install.** Use a Linux server with an x64 or ARM64 processor. A lightweight deployment can start with **1 CPU core and 1 GB of RAM**. We recommend at least **15 GB of free disk space** for installation. Plan capacity around your team’s size, storage needs, and workload.

For an online installation, the server needs access to the release site and the container image registry. Connect to the server over SSH and run the following command as `root`.

```bash
bash -c "$(curl -kfsSL https://release.monkeycode-ai.com/public/monkeyai-install.sh)"
```

When prompted, enter the absolute path to an empty installation directory and the URL your team will use to access MonkeyAI. At the end of the installation, save the server URL, admin email address, and generated password shown in the terminal.

**For the team administrator**

1. **Add a member.** Open the server URL in a browser and sign in to the admin console with the credentials from the installer. Go to **System → Members / Groups** and select **Add member**.
2. **Give the member access to a model.** Under **Resources → Models**, grant the member or their group access to a team model. If you need to add a model first, open **Connect a team model** in the [models and tools FAQ](#can-my-team-connect-its-own-ai-models-and-business-tools).

**For the team member**

[Download the client](https://work.baizhi.cloud/en/#clients) and enter the server URL your administrator gave you. Sign in with your own account, choose a model in a conversation, and describe your task. For example, give MonkeyAI this week’s sales data and ask for a summary table.

<details>
<summary>Trouble getting started?</summary>

- **The admin console won’t open.** Check the URL printed by the installer, including `http://` or `https://` and any port number it shows. Make sure your computer can reach the server at that address.
- **A member can’t sign in.** Check the server address entered in the client and confirm that the member has an account on that server.
- **A team model doesn’t appear in the client.** Ask the admin to check that the model is enabled and that you or your group have access.

</details>

**What you control when you self-host**

- **Keep control of your data.** Store team data on your own server. Decide who can access it, how to back it up, and how long to keep it.
- **Run on your own infrastructure.** Manage MonkeyAI’s configuration, monitor its status, and plan upgrades and maintenance around the way your team works.
- **Adapt it to your business.** Customize the open-source workspace, choose models and tools that suit your team, and connect your existing business systems.

For installation options, first sign-in, and maintenance, see the [self-hosting and operations guide](./monkeyai/README.en.md). For source deployments, see the [Docker Compose configuration](./monkeyai/docker-compose.yml).

## Try the demo

### Try the app as a team member

1. [Download the client](https://work.baizhi.cloud/en/#clients) for your device, then install and open it.
2. In the client, enter `https://demo.work.baizhi.cloud/` as the server address.
3. Enter your email address and sign in with the verification code you receive.

### Explore the web admin console

Open the [admin demo](https://admin.demo.work.baizhi.cloud/?lang=en-US) in your browser and sign in with the credentials below to explore team resources, permissions, usage, and billing. To try the member app, use the [demo server address for the client](#try-the-app-as-a-team-member).

| Item | Value |
| --- | --- |
| Address | <https://admin.demo.work.baizhi.cloud/?lang=en-US> |
| Demo email | `admin@baizhi.cloud` |
| Demo password | `work.baizhi.cloud` |

## Download the client

[Download MonkeyAI for your device](https://work.baizhi.cloud/en/#clients) from the official website.

## Plans and support

See the [official plan comparison](https://work.baizhi.cloud/en/#pricing) for current pricing and features.

| Feature | Free | Paid |
| --- | --- | --- |
| Price | $0 | [Contact sales](https://baizhi.cloud/consult?lang=en-US&product=monkeyai) |
| Team seats | Up to 10 | [Contact sales about seats](https://baizhi.cloud/consult?lang=en-US&product=monkeyai) |
| Cloud computers | Not included | Available |
| Custom branding | Not included | Available |
| AI agent hosting platform | Not included | Available |
| Automatic publishing of task outputs | Not included | Available |
| Technical support | Not included | Included |
| AI resources | Basic selection | Wider selection |

AI resources include skills, MCP connectors, experts, rules, and knowledge bases.

## FAQ

### Do I need to know how to code?

No. For everyday office or creative tasks, share any relevant files and describe your goal and the result you need in your own words. For example, ask MonkeyAI to turn your materials into a presentation or analyze a spreadsheet.

### Can my team connect its own AI models and business tools?

Yes. Configure your team’s model services and connect business tools through MCP. Use knowledge bases, skills, experts, and rules to tailor workflows to your team.

<details>
<summary>Connect a team model</summary>

1. In the admin console, open **Resources → Models**. Under **System models**, select **Add model**.
2. For a text model, choose **Large language model** and the protocol your provider uses. Enter the provider’s model ID in **Model name** and supply the base URL and API key as required. Set the context length and output limit to values the model supports.
3. Choose which members or groups can use the model, then save it. Those members can now select it in a conversation.

</details>

<details>
<summary>Connect a business tool with MCP</summary>

1. In the admin console, open **Resources → Connectors** and select **Add connector**. Enter the MCP server’s URL and a description.
2. Choose how members will authenticate. If your team manages credentials centrally, set them up here.
3. Test the connection to see the available tools. Select the tools to share, choose which members or groups can use them, and save the connector.

If the connector requires individual credentials, each member signs in to the service or enters their credentials in the client. Members can then select the connector in a conversation and describe the task.

</details>

### Where does my data go if I self-host?

Team data is stored on your own server. When you use an external model or tool, relevant content is still sent to the service you configure. Choose providers and configure permissions and data access to suit your organization’s requirements.

### Can I modify or build on the source code?

Yes. You can inspect, modify, and build on the source code. Use, modification, and redistribution are subject to the repository’s [AGPL-3.0 license](./LICENSE).

## Community and support

Join our [Discord community](https://discord.gg/2pPmuyr4pP) to ask questions, share tips, and learn how others use and deploy MonkeyAI.

- [Contact sales](https://baizhi.cloud/consult?lang=en-US&product=monkeyai)
- [Report an issue or suggest an improvement](https://github.com/chaitin/MonkeyAI/issues)

## Development and repository layout

- [Self-hosting and operations guide](./monkeyai/README.en.md) · [Docker Compose configuration](./monkeyai/docker-compose.yml)
- [Backend development guide](./monkeyai/backend/README.en.md) · [Source](./monkeyai/backend/)
- [Admin API reference](./monkeyai/backend/api/admin.en.md) · [Agent API reference](./monkeyai/backend/api/agent.en.md)
- [Web admin console development guide](./monkeyai/web/README.en.md) · [Source](./monkeyai/web/)
- [Website development guide](./monkeyai/landing/README.en.md) · [Source](./monkeyai/landing/)

## License

MonkeyAI is open source under the [GNU Affero General Public License v3.0](./LICENSE).
