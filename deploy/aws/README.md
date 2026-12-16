# Deploying KK BSS on AWS

One EC2 server runs the API, the web app and Caddy (automatic HTTPS). The database is an
Amazon RDS MySQL 8.4 instance with daily backups. Rough cost to start: about USD 45-60 a month
(t3.medium server + db.t4g.small database + storage), less with a 1-year reservation.

```
 browser ──https──> Caddy (EC2 :443) ──> web (nginx) ──> api (uvicorn) ──> RDS MySQL 8.4
                     certificates          admin app        migrations run    private, only
                     from Let's Encrypt    + shops :8081    on start          the server can reach it
```

## 1. Network and database

1. **Region**: pick one close to your users (e.g. `ap-south-1` Mumbai, `eu-central-1` Frankfurt)
   and use it for everything below.
2. **Security groups** (VPC > Security groups), in the default VPC:
   - `kkbss-web`: inbound TCP 80 and 443 from anywhere, TCP 22 from **your own IP** only.
   - `kkbss-db`: inbound TCP 3306 from the security group `kkbss-web` only.
3. **RDS** (RDS > Create database): Standard create, MySQL **8.4**, template *Production* or
   *Dev/Test*, `db.t4g.small` (or `db.t4g.micro` while testing), 20 GB gp3 with storage
   autoscaling, master user `admin` with a generated password, **Public access: No**, security
   group `kkbss-db`, initial database name `kkbss`, automated backups 7 days, deletion
   protection on.
4. When it is *Available*, note the **endpoint**. From the server (step 2) create the app user:
   ```sql
   CREATE USER 'kkbss'@'%' IDENTIFIED BY '<strong password>';
   GRANT ALL ON `kkbss`.* TO 'kkbss'@'%';
   GRANT ALL ON `kkbss\_sandbox`.* TO 'kkbss'@'%';
   CREATE DATABASE kkbss_sandbox CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   ```
   (`mysql -h <endpoint> -u admin -p`)

## 2. Server

1. **EC2 > Launch instance**: Ubuntu Server 24.04 LTS, `t3.medium` (2 vCPU, 4 GB), a new key
   pair (keep the `.pem` file safe), security group `kkbss-web`, 30 GB gp3 disk.
2. **Elastic IP**: allocate one and associate it with the server, so the address never changes.
3. **DNS**: at your domain's DNS, add an `A` record for the admin domain
   (e.g. `admin.example.com`) pointing at the Elastic IP.
4. Sign in and set it up:
   ```bash
   ssh -i kkbss.pem ubuntu@<elastic-ip>
   git clone https://github.com/rajivtomer/KK_BSS.git ~/kkbss   # private repo: use a deploy key or token
   bash ~/kkbss/deploy/aws/setup-server.sh https://github.com/rajivtomer/KK_BSS.git <branch>
   nano ~/kkbss/.env      # fill in from env.aws.example
   exit                   # sign in again so Docker works without sudo
   ```
5. Start it: `cd ~/kkbss && deploy/aws/deploy.sh`. The first start builds the images (a few
   minutes), runs every database migration and creates the Super Admin from `BOOTSTRAP_ADMIN_*`.
6. Open `https://<APP_DOMAIN>`, sign in, change the password and set up 2FA. Then remove
   `BOOTSTRAP_ADMIN_PASSWORD` from `.env`.

## 3. Copying an existing database (optional)

Do this **before** the first start (step 2.5), into the empty RDS database.

1. On the computer with the data: `deploy/aws/copy-database.sh export 127.0.0.1 3306 <user> <db> > kkbss.sql.gz`
2. `scp -i kkbss.pem kkbss.sql.gz ubuntu@<elastic-ip>:~/`
3. On the server: `deploy/aws/copy-database.sh import <rds-endpoint> 3306 kkbss kkbss ~/kkbss.sql.gz`
4. Use the **same `APP_SECRET_KEY`** as the old install in `.env`, or saved supplier keys,
   mail passwords, payment keys and 2FA secrets can't be read.
5. Uploaded files live outside the database. Copy them into the server's volumes:
   ```bash
   # on the old computer, from the backend folder
   tar czf files.tgz media storefronts
   scp -i kkbss.pem files.tgz ubuntu@<elastic-ip>:~/
   # on the server, after the first start
   docker compose -f deploy/aws/docker-compose.aws.yml cp ~/files.tgz api:/tmp/files.tgz
   docker compose -f deploy/aws/docker-compose.aws.yml exec api tar xzf /tmp/files.tgz -C /app
   ```
6. Then run `deploy/aws/deploy.sh`. Migrations bring the copied database up to date.

## 4. Updates

```bash
ssh -i kkbss.pem ubuntu@<elastic-ip>
cd ~/kkbss && deploy/aws/deploy.sh
```

## 5. After go-live

- **Email**: Settings > Email (Amazon SES, Gmail or any SMTP). AWS blocks outgoing port 25 on
  EC2; use 587 or 465.
- **Payments**: Stripe webhooks need the public https address, which `PUBLIC_BASE_URL` gives.
- **Shop domains**: a shop's own domain only needs a CNAME to `APP_DOMAIN`; Caddy gets its
  certificate on the first visit, once the shop is open on that domain.
- **Backups**: RDS keeps daily snapshots (7 days). Take a manual snapshot before big changes.
  Uploaded files sit on the EC2 disk: turn on *Data Lifecycle Manager* daily EBS snapshots.
- **Logs**: `docker compose -f deploy/aws/docker-compose.aws.yml logs -f api`.
- Partner sub-domains (`PARTNER_LOGIN_DOMAIN`) and shop sub-domains (`STORE_DOMAIN`) need a
  wildcard certificate (DNS challenge); set them up later if wanted.
