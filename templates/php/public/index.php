<?php
declare(strict_types=1);

$title = 'Your PHP site is live.';
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title><?= htmlspecialchars($title, ENT_QUOTES, 'UTF-8') ?></title>
  <link rel="stylesheet" href="style.css">
  <script src="app.js" defer></script>
</head>
<body>
  <main>
    <h1><?= htmlspecialchars($title, ENT_QUOTES, 'UTF-8') ?></h1>
    <p>Edit <code>public/index.php</code> for server-side content and <code>public/app.js</code> for browser behavior.</p>
    <button type="button" id="test-js">Test JavaScript</button>
    <output id="js-status" aria-live="polite"></output>
  </main>
</body>
</html>
