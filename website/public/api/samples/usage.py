import csv
import os
import sys

from telkolab import B2C

telko = B2C(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)

found = telko.assigned_list(reference="ORDER-1042")
if not found:
    raise SystemExit("No plan with this order number.")

table = csv.writer(sys.stdout)
table.writerow(["started_at", "country", "network", "data_mb"])
limit, offset = 500, 0
while True:
    records = telko.cdrs(found[0]["id"], limit=limit, offset=offset)
    for r in records:
        table.writerow([r["started_at"], r["country"], r["network"], r["data_mb"]])
    if len(records) < limit:
        break
    offset += limit
