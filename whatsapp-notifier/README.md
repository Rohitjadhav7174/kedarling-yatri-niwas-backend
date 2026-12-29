# Kedarling WhatsApp messages

Sends a WhatsApp message automatically for every new booking: an alert to the hotel,
and (optional) a confirmation to the guest. No API key needed.

## Start

- **Mac:** double-click `start-mac.command`
- **Windows:** double-click `start-windows.bat`

A setup page opens in your browser (http://localhost:3005). Follow the 4 steps on it:

1. **Link WhatsApp** – scan the QR code with the phone that will send messages
   (WhatsApp → Settings → Linked devices → Link a device)
2. **Who gets the messages** – hotel alert numbers
3. **Test** – click "Send test message"
4. **Connect to your bookings** – paste `MONGODB_URI` from Vercel (backend project → Settings → Environment Variables)

Leave the black window open and the computer on. To stop, close the black window.

> Use a **spare WhatsApp number** for sending. WhatsApp does not officially allow
> automated tools, so a number can get banned.

Needs [Node.js](https://nodejs.org) (version 20 or newer) on the computer.

## Run it online instead (no computer needed)

Runs on [Render](https://render.com) using `render.yaml` in the backend repository.
It does **not** run on Vercel: it must stay connected to WhatsApp all the time.

1. **MongoDB Atlas → Database Access** → edit the database user used in `MONGODB_URI`
   → add the role **readWrite** on the database **whatsapp_notifier**.
   The WhatsApp login, settings and the list of messaged bookings are kept there.
2. **Render → New → Blueprint** → choose the backend repository. Fill in:
   - `MONGODB_URI` – the database link
   - `SETUP_PASSWORD` – a password for the setup page
   - `ALERT_NUMBERS` – admin WhatsApp number(s), e.g. 919876543210 (can be changed later on the setup page)
3. Open the service's address (`https://….onrender.com`). The username can be anything; the password is `SETUP_PASSWORD`.
   Scan the QR code and send a test message.
4. **Stop the copy on the computer**, otherwise every booking is messaged twice.

On Render's free plan the service visits itself every 10 minutes so it does not fall asleep.
For a client, the paid Starter plan is more reliable (set `KEEP_AWAKE=false` there if you like).
