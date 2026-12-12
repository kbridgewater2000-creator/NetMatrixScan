# Contributing

## Report a phone or router

Open an issue with the phone model and Android version, or the router model and firmware, and say what worked and what did not. **Remove passwords, public IP addresses, MAC addresses and customer names first.**

## Add a router

1. Copy the closest file in `src/routers` and implement `RouterSession` from `src/routers/types.ts`.
2. Register it in `src/routers/index.ts`, including how to detect it.
3. Add a mock and tests to `tests/routers.test.ts`: sign-in, wrong password, listing devices, block, unblock.
4. Keep rules you did not create. Only change or delete entries the app added, or the one for the device in question.
5. State in the pull request whether you tried it on real hardware.

## Before a pull request

Run `npm test`, `npm run build`, and, for Android changes, `./gradlew testDebugUnitTest` in `android`.

Not accepted: ARP spoofing, deauthentication, password guessing, or anything else that acts on a network without the router owner's login.
