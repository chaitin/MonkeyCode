<p align="center">
  <img src="./monkeyai/landing/public/monkeyai-logo.png" alt="MonkeyAI logo" width="112" />
</p>

# MonkeyAI

**An open-source AI workspace for teams, with enterprise management tools.**

Describe what you need in plain language, and MonkeyAI can create a presentation, write code, or turn a design brief into artwork. Your team can share resources, manage access in one place, and run the workspace on its own infrastructure.

[Website](https://work.baizhi.cloud/) · [Documentation](https://work.docs.baizhi.cloud/) · [Self-hosting](#self-hosting) · [Client downloads](https://work.baizhi.cloud/) · [Community](#community-and-support)

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](./LICENSE)

## Office work, coding, and design

Start in the same workspace for all three. Share your source material, describe your goal, and tell the AI what you want it to deliver.

<table>
  <thead>
    <tr><th scope="col" width="35%">Preview</th><th scope="col">Use case</th></tr>
  </thead>
  <tbody>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-office.webp" alt="AI chat alongside a spreadsheet and a presentation editor" width="280" /></td>
      <td>
        <strong>Office work: turn source material into finished documents</strong>
        <p>Create presentations, draft documents, work with spreadsheets, and organize files. Start with a collection of notes and files and turn them into something you can share.</p>
        <p><em>Example:</em> Turn these notes into a presentation for my team and summarize the key figures from the spreadsheet.</p>
      </td>
    </tr>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-coding.webp" alt="AI chat alongside a code editor and a terminal" width="280" /></td>
      <td>
        <strong>Coding: turn requirements into working code</strong>
        <p>Use AI to design the architecture, implement features, and fix bugs while you focus on the technical decisions that need your judgment.</p>
        <p><em>Example:</em> Implement the feature described in this specification, add tests, and fix any issues you find when running it.</p>
      </td>
    </tr>
    <tr>
      <td><img src="./monkeyai/landing/src/assets/scene-design.webp" alt="AI chat alongside image design and video creation tools" width="280" /></td>
      <td>
        <strong>Design: turn ideas into visual work</strong>
        <p>Explore an idea through posters, graphic design, interactive experiences, or short dramas. Choose the medium that best fits what you want to say.</p>
        <p><em>Example:</em> Design a poster around the event theme and create a matching page layout.</p>
      </td>
    </tr>
  </tbody>
</table>

## Team administration

Use the admin console to manage your team's AI resources, control access, and track usage in one place.

| Capability | What your team can do |
| --- | --- |
| Shared resources | Share models, knowledge bases, skills, experts, MCP connectors, and rules so members can reuse what the team has already set up. |
| Usage and billing | Track resource usage and manage usage-based billing. |
| Access control and auditing | Control who can access resources and audit how those resources are used. |
| Team usage statistics | Review team usage statistics to decide how to allocate resources. |

Connect your own model services and use MCP connectors to integrate your business tools. Combine them with knowledge bases, skills, experts, and rules to fit the way your team works.

## Self-hosting

Set up a MonkeyAI server for your team with one command:

```bash
bash -c "$(curl -kfsSL https://release.monkeycode-ai.com/public/monkeyai-install.sh)"
```

A lightweight setup needs **1 CPU core and 1 GB of RAM**. Adjust resources to suit your team size, storage needs, and workload.

- **Keep control of your data.** Store team data on your own server and set your own access, backup, and retention policies.
- **Run on your own infrastructure.** Manage the service configuration, monitor its status, and schedule upgrades and maintenance when they suit your team.
- **Adapt the workspace to your business.** Customize the open-source code, choose your models and tools, and connect the systems you already use.

For installation and configuration, see the [deployment guide](https://work.docs.baizhi.cloud/). To run from source with Docker Compose, configure proxies and certificates, back up your data, or upgrade, see the repository's [deployment and operations guide](./monkeyai/README.md).

## Try the demo

### Try the client

1. Download the client from the [official website](https://work.baizhi.cloud/).
2. Enter the demo server address: `https://demo.work.baizhi.cloud/`.
3. Sign in with the verification code sent to your email address.

### Try the admin console

Open the [demo admin console](https://admin.demo.work.baizhi.cloud/) to explore team resources, permissions, usage statistics, and billing.

| Field | Value |
| --- | --- |
| URL | <https://admin.demo.work.baizhi.cloud/> |
| Demo account | `admin@baizhi.cloud` |
| Demo password | `work.baizhi.cloud` |

## Client downloads

Download the client for your platform from the [official website](https://work.baizhi.cloud/).

## Plans and services

See the [official plan comparison](https://work.baizhi.cloud/en/#pricing) for current pricing and features.

| Feature | Free | Paid |
| --- | --- | --- |
| Price | ¥0 | [Contact sales](https://baizhi.cloud/consult) |
| Team seats | Up to 10 seats | Contact sales for seat options |
| Cloud computers | Not included | Available |
| Custom branding | Not included | Available |
| AI agent hosting platform | Not included | Available |
| Automatic publishing of deliverables | Not included | Available |
| Technical support | Not included | Included |
| AI resources | Basic selection | Broader selection |

AI resources include skills, MCP integrations, experts, rules, and knowledge bases.

## Community and support

Join the [Discord community](https://discord.gg/2pPmuyr4pP) or the WeChat group to ask questions and share tips on using and deploying MonkeyAI. Scan the QR code below to join the WeChat group and get AI resource packs.

<img src="./monkeyai/landing/public/wecom-community-qr.png" alt="QR code for the MonkeyAI WeChat group" width="200" />

- [Product documentation](https://work.docs.baizhi.cloud/)
- [Enterprise inquiries and sales](https://baizhi.cloud/consult)
- [Report an issue or suggest an improvement](https://github.com/chaitin/MonkeyCode/issues)

## License

This project is licensed under the [GNU Affero General Public License v3.0](./LICENSE).
