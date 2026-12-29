import os
from telkolab import B2C, TelkolabError

telko = B2C(
    address=os.environ["TELKOLAB_ADDRESS"],
    key=os.environ["TELKOLAB_KEY"],
)


def my_plans(email):
    try:
        found = telko.details(email=email)
    except TelkolabError as error:
        if error.code == "not_found":
            return []  # new here
        raise
    return [plan for esim in found["esims"] for plan in esim["plans"]] + found["waiting"]


# Check on your side who is signed in before you show this.
for plan in my_plans("traveller@example.com"):
    left = plan["data_left_mb"] if plan["data_left_mb"] is not None else plan["data_mb"]
    print(plan["plan_name"], "|", plan["status"], "|", "unlimited" if plan["data_unlimited"] else f"{left} MB left")
