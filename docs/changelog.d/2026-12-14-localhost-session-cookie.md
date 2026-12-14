### docs: lokale Stacks auf `localhost` teilen sich das Sitzungs-Cookie (#3002)

`docs/local-dev.md` sagt jetzt, dass `idaria-dev`, eine zweite Dev-Umgebung und der Produkt-Stack
trotz eigener Ports dasselbe Cookie `idaria_session` für `localhost` setzen: Browser trennen
Cookies nach Host, nicht nach Port, eine Anmeldung am einen Stack meldet den anderen ab. Abhilfe
ist ein anderer Host-Name (`127.0.0.1`) oder ein eigenes Browser-Profil; die Tabelle „Typische
Fehler“ führt den Fall, und die Zeile zum Login nach `reset` nennt den Host statt des Ports.
Kein Code geändert.
