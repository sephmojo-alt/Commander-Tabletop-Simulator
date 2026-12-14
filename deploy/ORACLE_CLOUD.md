# Hosting Mind Sculptor 24/7 on Oracle Cloud Always Free (\$0/mo)

Mind Sculptor runs as a single Docker container (`@mind-sculptor/server` + built React client) behind **Caddy** for automatic free HTTPS & WebSockets (`wss://`). Everything is preconfigured in `docker-compose.yml`, `Caddyfile`, and `scripts/oracle-setup.sh`.

---

## Step 1: Create Your Always Free Ubuntu VM

1. Sign in (or sign up) at [cloud.oracle.com](https://cloud.oracle.com/).
2. Go to **Compute → Instances → Create Instance**:
   - **Name:** `mind-sculptor`
   - **Image:** **Canonical Ubuntu 24.04** (or 22.04) — *Always Free-eligible*
   - **Shape:**
     - **Recommended:** `VM.Standard.A1.Flex` (Ampere ARM — pick **1–2 OCPUs** and **6–12 GB RAM**, well inside the 4 OCPU / 24 GB Always Free quota)
     - **Fallback (if ARM is out of capacity in your region):** `VM.Standard.E2.1.Micro` (AMD — 1 OCPU / 1 GB RAM, Always Free, plenty for Mind Sculptor!)
   - **Networking:** Keep **Assign a public IPv4 address** checked.
   - **Add SSH keys:** Click **Save Private Key** (keep the `.key` file safe!).
3. Click **Create** and wait ~1 minute until the instance is **Running**. Copy its **Public IP address**.

---

## Step 2: Open Ports 80 & 443 in Oracle VCN Firewall

Oracle blocks web traffic by default in its cloud firewall (even after opening Ubuntu's firewall):

1. On your Instance page, click the **Subnet** link under *Primary VNIC*.
2. Click **Default Security List** → **Add Ingress Rules**:
   - **Rule 1 (HTTP):**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `80`
   - **Rule 2 (HTTPS / WSS):**
     - Source CIDR: `0.0.0.0/0`
     - IP Protocol: `TCP`
     - Destination Port Range: `443`
3. Click **Add Ingress Rules**.

---

## Step 3: SSH In & Run the 1-Command Setup

From PowerShell on Windows (replace `<key-file>` and `<PUBLIC_IP>`):

```powershell
ssh -i C:\path\to\ssh-key.key ubuntu@<PUBLIC_IP>
```

Once connected to your Ubuntu VM, run **one** of these commands:

### Option A — Instant Launch via IP (No Domain Needed)
```bash
curl -fsSL https://raw.githubusercontent.com/sephmojo-alt/Commander-Tabletop-Simulator/feat/mind-sculptor/scripts/oracle-setup.sh | bash
```
Then open `http://<PUBLIC_IP>/` in your browser!

### Option B — With Your Custom Domain (Automatic Free HTTPS + `wss://`)
First, at your domain registrar (Cloudflare, Namecheap, GoDaddy, Porkbun, etc.), add an **`A` record**:
- **Host / Name:** `play` (for `play.yourdomain.com`) or `@` (for `yourdomain.com`)
- **Value:** `<PUBLIC_IP>`
- *(If using Cloudflare DNS, set proxy status to **DNS only** first while Let's Encrypt issues the cert, or set SSL/TLS mode to **Full (strict)**.)*

Then run on your Ubuntu VM:
```bash
curl -fsSL https://raw.githubusercontent.com/sephmojo-alt/Commander-Tabletop-Simulator/feat/mind-sculptor/scripts/oracle-setup.sh | DOMAIN=play.yourdomain.com bash
```
Caddy automatically obtains and renews a free Let's Encrypt TLS certificate. Open `https://play.yourdomain.com/` — WebSockets (`wss://`) and room invite links (`?room=RM_...`) work automatically!

---

## Updating Later

Whenever you push new commits to GitHub:

```bash
cd ~/mind-sculptor
git pull
sudo docker compose up -d --build
```

## Useful Commands on the VM

```bash
# Check live logs
sudo docker compose logs -f mind-sculptor

# Check server health
curl http://127.0.0.1/health

# Restart server
sudo docker compose restart mind-sculptor
```
