# Put TakeMyBook on AWS

This uses **Amazon Lightsail**, AWS's simple fixed-price servers. You click through steps 1 to 4 in the browser, and one script does the rest.

## 1. Create the server

1. Sign up at https://aws.amazon.com (it asks for a card), then open https://lightsail.aws.amazon.com.
2. Choose **Create instance**. Region: **Sydney** (this account can only use that one).
3. Platform: **Linux/Unix**. Choose **OS Only**, then **Ubuntu 24.04 LTS**.
4. Turn on **automatic snapshots**. This is your daily backup.
5. Networking: **Dual-stack**, so the server has an IPv4 address.
6. Size: the **$7 a month** plan is a good start. Check the price and any free months shown there. Create it and wait until it says *Running*.

## 2. Give it a fixed address and open HTTPS

1. In Lightsail's **Networking** section, create a **static IP** in the same region and attach it to the server. Note the address.
2. Open the server's own **Networking** tab. Under the IPv4 firewall, add a rule: application **HTTPS** (port 443). Leave HTTP (80) and SSH (22) as they are.

## 3. Point the domain at it

Where you bought takemybook.in, open the DNS settings and add these two records. Remove any other A, AAAA or CNAME record for the same two names, such as a parking page.

| Type | Name | Value |
| --- | --- | --- |
| A | `@` | your static IP |
| A | `www` | your static IP |

This usually takes a few minutes, and sometimes a few hours.

## 4. Install the site

On the server's page in Lightsail, choose **Connect using SSH**. A black window opens in the browser. Paste these two lines, one at a time:

```bash
curl -fsSLO https://raw.githubusercontent.com/pshivam111/takemybook/main/deploy/setup.sh
```

```bash
sudo bash setup.sh takemybook.in
```

When it says *Done*, open https://takemybook.in. The first visit can take a minute while the HTTPS certificate is made.

## 5. Make yourself admin

Sign up on the site, then run this in the same window with the email you used:

```bash
sudo takemybook admin you@example.com
```

`/admin` on the site then shows reports, and lets you remove a book or ban a person.

## 6. Turn on email

Until this is done, "Forgot password" and new-message emails do not work. You need the SMTP details of a mail account.

```bash
sudo nano /etc/takemybook.env
```

Remove the `#` before `SMTP_URL` and `MAIL_FROM` and fill them in. Use port 465 or 587, because AWS restricts port 25. Save with Ctrl+O and Enter, leave with Ctrl+X, then:

```bash
sudo takemybook restart
```

## 7. Set a spending alert

In the AWS console, open **Billing and Cost Management**, then **Budgets**, and create a monthly budget of about $10 with an email alert. An alert warns you; it does not stop charges. A stopped server can still be charged, so delete the server, its static IP and its snapshots if you no longer want them.

## Later

| To do this | Run |
| --- | --- |
| Get the newest version from GitHub | `sudo takemybook update` |
| See what went wrong | `sudo takemybook logs` |
| Restart the site | `sudo takemybook restart` |

**If the server breaks:** create a new instance from the latest snapshot, move the static IP to it, and add the HTTPS firewall rule again. Books, photos and accounts live in `/var/lib/takemybook`.
