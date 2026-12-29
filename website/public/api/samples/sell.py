import os
from telkolab import B2C

telko = B2C(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)

plans = telko.plans(country="IN")
if not plans:
    raise SystemExit("Nothing on sale for this country.")

# Ask again just before the payment, so nobody pays for a plan you cannot give.
plan = telko.plan(plans[0]["id"])
if not plan["available"]:
    raise SystemExit(f"Not available: {plan['unavailable_reason']}")

# Take the payment here, your own way. Save your order number before the next line.
sold = telko.assign({
    "plan_id": plan["id"],
    "reference": "ORDER-1042",
    "customer": {"email": "traveller@example.com", "first_name": "Asha"},
})

print("Keep this id with your order:", sold["plan"]["id"])
if sold["esim"]:
    print("Turn this into a QR code:", sold["esim"]["install"]["activation_code"])
else:
    print("Accepted. The eSIM follows when one is free.")
