# Schlaf-Report

Eine kleine Web-App, die Schlafdaten aus einer Google-Tabelle zeigt. Hier liegt nur die Seite selbst, keine Schlafdaten: Die App holt sie mit einem geheimen Schlüssel aus einem privaten Google Apps Script.

- `index.html`, `style.css`: Aufbau und Aussehen
- `runtime.js`: Verbindung zum Apps Script, Zwischenspeicher auf dem Gerät
- `app.js`: Berechnungen und Diagramme
- `sw.js`, `manifest.webmanifest`: machen aus der Seite eine installierbare App
- `d3.min.js` ([D3](https://d3js.org), ISC), `qrcode.js` ([qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator), MIT)
