import csv
import os
import sys

from telkolab import B2B

telko = B2B(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)

table = csv.writer(sys.stdout)
table.writerow(["created_at", "type", "amount", "balance_after", "order_number"])
limit, before = 200, None
while True:
    entries = telko.transactions(limit=limit, before=before)
    for e in entries:
        table.writerow([e["created_at"], e["type"], e["amount"], e["balance_after"], e["order_number"]])
    if len(entries) < limit:
        break
    before = entries[-1]["id"]
