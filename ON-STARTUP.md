# After restarting the Mac

What to do so that android.elliscode.com and iphone.elliscode.com are back up after this Mac
restarts.

Nothing starts by itself unless autostart is installed (see below). Either way, **someone has to
log in at the Mac**: FileVault is on, so macOS asks for the password at every boot and doesn't
allow automatic login.

## Without autostart: start everything by hand

1. **Log in to the Mac** (FileVault password).
2. **Android:** open **OrbStack**, then from the project folder:
   ```sh
   docker compose up -d
   ```
   This also re-applies the binder permission fix, which OrbStack loses at every reboot. Android
   takes about a minute to boot.
3. **Android server**, in a terminal:
   ```sh
   cd server && npm start
   ```
4. **iPhone:** unlock the phone, then in a terminal from the project folder:
   ```sh
   ./scripts/ios/start-wda.sh
   ```
   Wait for `WebDriverAgent is ready`. Then, in another terminal:
   ```sh
   cd server && npm run start:iphone
   ```
5. **Caddy** (HTTPS for both sites), in a terminal from the project folder:
   ```sh
   caddy run --config Caddyfile
   ```

That's four terminals plus Docker. Login codes for the flip phone appear in the two server
terminals.

## Recommended: install autostart once

```sh
./scripts/install-autostart.sh
```

Also turn on **start at login** in OrbStack's settings. Before installing, stop any copies you
started by hand (Ctrl+C in each terminal), or they'll clash on ports.

After that, **logging in to the Mac starts everything**:
- Android
- the Android server
- Caddy
- WebDriverAgent, with its watchdog
- the iPhone server
- the weekly WebDriverAgent re-sign

The iPhone parts are included because `ios/config.env` exists. Servers restart by themselves if
they crash.

Logs go to `logs/` in the project folder. Login codes are in `logs/server.log` (Android) and
`logs/iphone-server.log` (iPhone), for example: `tail -f logs/server.log`.

To remove autostart: `./scripts/install-autostart.sh --uninstall`.

## The catch: someone has to log in

Autostart runs when you **log in**, not at boot. With FileVault on, macOS doesn't allow automatic
login, so after any restart someone has to type the password at the Mac. That includes after a
power cut: the Mac restarts by itself, but then waits at the FileVault screen.

Two ways to soften that:
- **Restarts you plan:** run
  ```sh
  sudo fdesetup authrestart
  ```
  It restarts and unlocks FileVault once, so the Mac comes back up logged in and autostart runs.
- **Power cuts with nobody there:** the only way is to turn FileVault off (System Settings →
  Privacy & Security), so that automatic login can be turned on (System Settings → Users &
  Groups). That's a security trade-off: the Mac's disk would no longer be encrypted at rest.

## The iPhone

- Unlock the iPhone after the Mac restarts, so WebDriverAgent can start on it.
- If the iPhone itself restarted, it needs its passcode once before WebDriverAgent can run.
- Check that Auto-Lock is still **Never**.
- If it was unplugged for a while, see [PLUG-AND-PLAY-IPHONE.md](PLUG-AND-PLAY-IPHONE.md). After
  6 days or more, re-sign WebDriverAgent first.

## Checking it's all up

```sh
docker ps --filter name=android                     # Android: "Up"
curl -s -o /dev/null -w "%{http_code}\n" 127.0.0.1:8080/   # Android server: 200
curl -s 127.0.0.1:8100/status | grep ready          # WebDriverAgent: "ready" : true
curl -s -o /dev/null -w "%{http_code}\n" 127.0.0.1:8081/   # iPhone server: 200
```

Then open https://android.elliscode.com and https://iphone.elliscode.com on the flip phone.
