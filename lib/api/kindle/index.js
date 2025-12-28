'use strict';
// Simple HTML page for Kindle/e-ink displays
// Displays the glucose plot SVG and auto-refreshes every minute
// No JavaScript required - uses meta refresh

module.exports = function create (app, wares, ctx) {
  const express = require('express');
  const router = express.Router();
  const needRead = ctx.authorization.isPermitted('api:entries:read');

  router.get('/', needRead, function (req, res) {
    // Get query parameters with defaults optimized for Kindle displays
    // Kindle Paperwhite landscape: 1024x758, but 800x600 is good for e-ink refresh
    const width = parseInt(req.query.width) || 800;
    const height = parseInt(req.query.height) || 600;
    const minutes = parseInt(req.query.minutes) || 180;
    // E-ink optimization: force light theme and simple style for better contrast
    // E-ink displays work best with high contrast black on white
    const theme = req.query.theme || 'light';
    const style = req.query.style || 'simple';
    
    // Build the plot URL with e-ink optimized parameters
    const plotUrl = `/api/v1/plot.svg?width=${width}&height=${height}&minutes=${minutes}&theme=${theme}&style=${style}`;
    
    // Calculate seconds until next minute for refresh
    const now = new Date();
    const secondsUntilNextMinute = 60 - now.getSeconds();
    
    // Build simple HTML with meta refresh and e-ink optimizations
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="refresh" content="${secondsUntilNextMinute}">
    <title>CGM Monitor</title>
    <style>
        /* E-ink optimized styles: high contrast, simple layout */
        body {
            margin: 0;
            padding: 0;
            background-color: #ffffff;
            display: flex;
            justify-content: center;
            align-items: center;
            min-height: 100vh;
            font-family: sans-serif;
        }
        .container {
            text-align: center;
            max-width: 100%;
            padding: 10px;
        }
        img {
            max-width: 100%;
            height: auto;
            display: block;
            /* E-ink optimization: sharp edges, no anti-aliasing */
            image-rendering: -webkit-optimize-contrast;
            image-rendering: crisp-edges;
        }
        .timestamp {
            color: #000000;
            font-size: 16px;
            font-weight: bold;
            margin-top: 15px;
            /* High contrast for e-ink readability */
        }
    </style>
</head>
<body>
    <div class="container">
        <img src="${plotUrl}" alt="Glucose Monitor">
        <div class="timestamp">Last updated: ${now.toLocaleString()}</div>
    </div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.send(html);
  });

  return router;
};
