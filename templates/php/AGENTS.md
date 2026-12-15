# Project instructions

Run project commands from this project's root. Use the bundled PHP executable available as `$env:MARTUN_PHP` in Martun's Codex sessions. Keep PHP entry points and public assets under `public/`.

```powershell
& $env:MARTUN_PHP -n -l .\public\index.php
```

Use plain browser JavaScript in `public/app.js`. Use **Host Website** in Martun to open the site in Chrome. If running the preview from PowerShell, stop any existing preview first.

```powershell
& $env:MARTUN_PHP -n -S 127.0.0.1:8000 -t .\public
```

