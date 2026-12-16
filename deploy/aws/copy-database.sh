#!/usr/bin/env bash
# Copy a MySQL database into the new (empty) RDS database.
#
# 1) On the computer that has the data (e.g. your Mac), export it:
#      deploy/aws/copy-database.sh export <host> <port> <user> <database>   > kkbss.sql.gz
#    (asks for the password; leaves the source database untouched)
# 2) Copy kkbss.sql.gz to the server:  scp -i key.pem kkbss.sql.gz ubuntu@<server>:~/
# 3) On the server, load it into RDS (stop the API first so nothing writes meanwhile):
#      deploy/aws/copy-database.sh import <rds-endpoint> 3306 <user> <database> ~/kkbss.sql.gz
#
# The sandbox database (<database>_sandbox) can be copied the same way if you use it.
# APP_SECRET_KEY in the server's .env MUST be the same as on the source install: saved keys,
# passwords and 2FA secrets in the database are encrypted with it.
set -euo pipefail
MODE="${1:?export or import}"; HOST="${2:?host}"; PORT="${3:?port}"; USER_="${4:?user}"; DB="${5:?database}"
read -rsp "MySQL password for $USER_@$HOST: " PW; echo >&2
export MYSQL_PWD="$PW"
case "$MODE" in
  export)
    mysqldump -h "$HOST" -P "$PORT" -u "$USER_" --single-transaction --routines --triggers \
      --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 "$DB" | gzip
    ;;
  import)
    FILE="${6:?path to the .sql.gz file}"
    COUNT=$(mysql -h "$HOST" -P "$PORT" -u "$USER_" -N -e \
      "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DB'")
    if [ "$COUNT" != "0" ]; then
      echo "Database $DB on $HOST already has $COUNT tables. Refusing to overwrite." >&2; exit 1
    fi
    gunzip -c "$FILE" | mysql -h "$HOST" -P "$PORT" -u "$USER_" --default-character-set=utf8mb4 "$DB"
    echo "Imported. Tables now: $(mysql -h "$HOST" -P "$PORT" -u "$USER_" -N -e \
      "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$DB'")"
    ;;
  *) echo "First argument must be export or import" >&2; exit 1 ;;
esac
