import os
from telkolab import B2B

telko = B2B(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)

wallet = telko.wallet()
print(f"{wallet['available']} {wallet['currency']} left for new orders ({wallet['state']})")
if wallet["state"] != "ok":
    raise SystemExit(1)
