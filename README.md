# Local Dev Launchpad

A local-only control room for registered JavaScript projects. It can list registered folders, start a project's `npm run dev`, stop that process tree, read its recent output, and check a small set of common localhost ports.

## Preview

![Local Dev Launchpad desktop preview](assets/preview-desktop.png)

[View the mobile preview](assets/preview-mobile.png).

## Run

Requires Node.js 18+ and npm. No packages to install.

```sh
npm start
```

Open the loopback URL printed in the terminal. Add a project by pasting its absolute folder path. Launchpad reads the `package.json` you selected and only starts it when you press **Start**. Registered paths are saved in `data/projects.json`; process output is kept in memory and trimmed.

## Check

```sh
npm test
```

The server binds to `127.0.0.1`. Port checks cover common development ports only. Starting a project's own dev script still executes that project code with your account's permissions.
