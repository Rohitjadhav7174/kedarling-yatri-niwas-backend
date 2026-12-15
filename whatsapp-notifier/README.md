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

Needs [Node.js](https://nodejs.org) (LTS) and Google Chrome on the computer.
