# Kedarling WhatsApp notifier

Sends WhatsApp messages automatically when a new booking is made:

- an **alert to the hotel** (numbers in `ALERT_NUMBERS`)
- a **confirmation to the guest** (if `SEND_TO_GUEST=true`)

It works like WhatsApp Web: you link a phone once by scanning a QR code. No API key is needed.

> **Important:** WhatsApp does not officially allow automated tools like this, so the number
> can get banned. Use a **spare WhatsApp number**, not the main hotel number. Messages are sent
> slowly (4–8 seconds apart) to keep the risk low.

## Needs

- A computer that stays **on and connected to the internet** (Mac or Windows)
- [Node.js](https://nodejs.org) (LTS version) and Google Chrome installed
- The database link `MONGODB_URI` (Vercel → backend project → Settings → Environment Variables)

## Setup (once)

1. Copy `.env.example` to `.env` and fill in `MONGODB_URI` and `ALERT_NUMBERS`.
2. Start it:
   - **Mac:** double-click `start-mac.command`
   - **Windows:** double-click `start-windows.bat`
3. A QR code appears. On the phone you want to send from, open
   **WhatsApp → Settings → Linked devices → Link a device** and scan it.
4. When it says **"WhatsApp ready"**, leave the window open. Done.

The link is remembered (folder `.whatsapp-session`), so next time it starts without a QR code.

## Useful

- `npm run preview` shows the messages for the latest booking without sending anything.
- `sent-bookings.json` remembers which bookings were already messaged, so nobody gets a message twice.
  On the very first start, older bookings are skipped.
- To link a different phone: close the window, delete the `.whatsapp-session` folder, start again.
