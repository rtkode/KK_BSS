import os
import time

from telkolab import B2B

telko = B2B(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)

plans = telko.plans(country="IN")  # cheapest first
if not plans:
    raise SystemExit("Nothing on sale for this country.")

# The same reference is the same order. After a crash, run this again: it is charged once.
order = telko.place_order({
    "plan_id": plans[0]["id"],
    "reference": "INV-1001",
    "customer": {"email": "traveller@example.com"},
})

for _ in range(12):
    if order["status"] not in ("processing", "awaiting_stock"):
        break
    time.sleep(5)
    order = telko.order(order["id"])
print(order["number"], order["status"], (order["install"] or {}).get("activation_code", "no eSIM yet"))
