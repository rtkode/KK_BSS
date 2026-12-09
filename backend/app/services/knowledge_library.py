"""The standard help library: eSIM and SIM articles every account's knowledge base starts with.

These are master data that ship with the app. Each account (platform, partners, accounts) gets
its own copy in `service_knowledge` with `source = "library"` and a `library_key`, written by
migration 0057 for accounts that already exist and by `tenancy.create_tenant` for new ones.
The chatbot and the ticket assistant search them like any other article.

Articles are grouped by the support categories' kinds (services/support.DEFAULT_CATEGORIES),
the same choices the chatbot's eSIM help offers ("Network and coverage" > "No signal", ...), so
a problem picked in the chat finds the article written for it (`kind` and `sub`). Each body is
written in short paragraphs that make sense on their own, because the bot answers with the one
paragraph that best fits the question.

An account may edit or delete its copies. An edited article becomes "manual" and is no longer
refreshed; `restore(db, tenant_id)` puts back deleted ones and refreshes untouched ones with
the current text here (Knowledge base > "Add standard articles").

The texts are our own, checked against public help pages from Apple, Google, Samsung and
major eSIM sellers (2026-12). Menu names change between phone models and software versions,
so the articles give the usual path and tell the customer what to look for.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

# The kinds of support categories and the name each has by default (services/support.py).
CATEGORY_NAMES: dict[str, str] = {
    "network": "Network and coverage",
    "data": "Data and speed",
    "esim": "eSIM and QR code",
    "activation": "Activation",
    "billing": "Billing and payments",
    "refund": "Refund",
    "plan": "Plans and top-ups",
    "account": "Account and sign-in",
    "other": "Something else",
}
SOURCE = "library"


@dataclass(frozen=True)
class Article:
    key: str
    kind: str
    sub: str | None
    title: str
    tags: tuple[str, ...]
    body: str

    @property
    def category(self) -> str:
        return CATEGORY_NAMES[self.kind]

    def all_tags(self) -> list[str]:
        out = [self.kind, *([self.sub] if self.sub else []), *self.tags]
        seen: list[str] = []
        for t in out:
            if t.lower() not in (s.lower() for s in seen):
                seen.append(t[:40])
        return seen[:20]


def _a(key: str, kind: str, sub: str | None, title: str, tags: str, body: str) -> Article:
    # Paragraphs are wrapped here to fit the source; the article keeps each one on one line.
    text = "\n\n".join(" ".join(p.split()) for p in body.strip().split("\n\n"))
    return Article(
        key, kind, sub, title, tuple(t.strip() for t in tags.split(",") if t.strip()), text
    )


ARTICLES: tuple[Article, ...] = (
    # ============================================================ eSIM and QR code
    _a(
        "esim.what-is",
        "esim",
        None,
        "What is an eSIM?",
        "esim, embedded sim, digital sim, what is",
        """
An eSIM is a SIM card built into your phone. Instead of inserting a plastic card, you download
a mobile plan to the phone by scanning a QR code or typing in an activation code. It works
like a normal SIM: it gives you mobile data, and calls and texts if your plan includes them.

You can keep your usual SIM (physical or eSIM) in the phone at the same time, so you can keep
your own number for calls and texts while you use the travel eSIM for data.

An eSIM can't be lost or damaged like a plastic card, and you can buy and install it before
you travel, so you have data the moment you land.
""",
    ),
    _a(
        "esim.compatible",
        "esim",
        None,
        "Does my phone support eSIM?",
        "compatible, compatibility, supported devices, eid, iphone, android, samsung, pixel",
        """
Most phones made since 2019 support eSIM, including iPhone XS, XR and newer, Google Pixel 3
and newer, and Samsung Galaxy S20, Z Fold, Z Flip and newer, plus many recent models from
other makers. Some versions sold in certain countries (for example many phones sold in
mainland China, Hong Kong and Macao) have no eSIM, so check your exact model.

Quick check on any phone: dial *#06#. If you see a long number labelled EID, your phone
supports eSIM.

On iPhone: go to Settings > General > About and scroll down. If you see a "Digital SIM" or
EID line, your iPhone supports eSIM.

On Android: look in Settings > Network & internet > SIMs (Pixel) or Settings > Connections >
SIM manager (Samsung). If you see an option to add an eSIM or download a SIM, your phone
supports it. Samsung also shows the EID in Settings > About phone > Status.

Your phone must also be unlocked (not tied to one carrier). See "Is my phone unlocked?".
""",
    ),
    _a(
        "esim.unlocked",
        "esim",
        "Can't scan or install",
        "Is my phone unlocked?",
        "carrier lock, locked phone, unlocked, sim lock, network lock, no sim restrictions",
        """
A phone that is carrier-locked only works with the carrier that sold it, so it can't install
or use an eSIM from anyone else. Phones bought on a contract or plan are often locked.

On iPhone: go to Settings > General > About and find Carrier Lock. "No SIM restrictions"
means the iPhone is unlocked. Anything else means it is locked.

On Android: menus differ by maker. On many phones the setting is under Settings > About phone
> SIM card status or Network lock status. Another check is to put in a SIM from a different
carrier: if the phone asks for an unlock code or says "SIM not supported", it is locked.

Only the carrier that locked the phone can unlock it. Ask them for a carrier unlock (often
free once the phone is paid off); it can take a few days. Once it is unlocked, install your
eSIM again.
""",
    ),
    _a(
        "esim.before-install",
        "esim",
        "Can't scan or install",
        "Before you install your eSIM",
        "install, before you travel, wifi, internet connection, prepare, checklist",
        """
Install your eSIM before you travel, while you have a good Wi-Fi connection. Installing needs
internet, and you will need data as soon as you land. Most plans only start counting days
when the eSIM first connects to a network in the destination, so installing early does not
use up your plan (check your plan's details to be sure).

Before you start, check that your phone supports eSIM and is unlocked, that it runs a recent
software version, and that you have the QR code open on another screen or printed, because
you need to scan it with the phone you are installing on.

Do not delete the eSIM once it is installed, even after you get home. Most eSIMs can only be
installed once, and a deleted eSIM usually can't be downloaded again.
""",
    ),
    _a(
        "esim.install-iphone",
        "esim",
        "Can't scan or install",
        "Install your eSIM on iPhone",
        "install, setup, iphone, ios, qr code, scan, add esim, cellular plan",
        """
To install on iPhone with the QR code: connect to Wi-Fi, go to Settings > Cellular (Mobile
Data in some countries) > Add eSIM (or Add Cellular Plan) > Use QR Code, and scan the code
with the camera. Tap Continue, then Add Cellular Plan. If you are asked for a confirmation
code, use the one in your order email.

You can also scan the code with the Camera app and tap the "Cellular Plan Detected"
notification. On iOS 17.4 and later, if the QR code is in an email or web page on the same
iPhone, touch and hold the code and tap Add eSIM.

When iPhone asks you to label the new line, give it a name you will recognise, such as
"Travel". Choose your usual number as the default line for calls and texts, and the eSIM for
mobile data (you can change this later in Settings > Cellular).

If you can't scan the code, see "Install your eSIM manually".
""",
    ),
    _a(
        "esim.install-android",
        "esim",
        "Can't scan or install",
        "Install your eSIM on Android (Samsung, Pixel and others)",
        "install, setup, android, samsung, galaxy, pixel, google, qr code, scan, add mobile plan",
        """
To install on Samsung Galaxy: connect to Wi-Fi, go to Settings > Connections > SIM manager
(SIM card manager) > Add eSIM (Add mobile plan) > Scan QR code from service provider, and scan
the code. Confirm to add the plan and wait until it shows as downloaded.

To install on Google Pixel: connect to Wi-Fi, go to Settings > Network & internet > SIMs >
Add SIM, choose to download or set up an eSIM, then scan the QR code and follow the prompts.

On other Android phones the path is usually Settings > Network & internet (or Connections,
or Mobile network) > SIMs or SIM manager > Add eSIM. Look for "Download SIM", "Add mobile
plan" or "Add eSIM".

After installing, turn the new eSIM on, set it as the SIM for mobile data, and turn on data
roaming for it.
""",
    ),
    _a(
        "esim.install-manual",
        "esim",
        "Can't scan or install",
        "Install your eSIM manually (without scanning the QR code)",
        "manual, activation code, sm-dp+, smdp, smdp address, enter details manually, lpa",
        """
If you can't scan the QR code (for example it is on the same phone), you can type in the
details from your order email: the SM-DP+ address (server address) and the activation code.
Copy them exactly, without spaces.

On iPhone: Settings > Cellular > Add eSIM > Use QR Code > Enter Details Manually (at the
bottom of the screen), then type the SM-DP+ address and the activation code.

On Samsung: Settings > Connections > SIM manager > Add eSIM > Scan QR code > Enter activation
code (or Enter code instead).

On Pixel and other Android phones: Settings > Network & internet > SIMs > Add SIM > set up
eSIM, then tap "Need help?" or "Enter it manually" on the scanning screen.

If the code is a single line starting with LPA:1$, that is the whole QR content: on Android
you can usually paste it as it is.
""",
    ),
    _a(
        "esim.qr-not-received",
        "esim",
        "QR code not received",
        "I haven't received my QR code",
        "qr code, not received, email, missing, spam, junk, order email, resend",
        """
Your QR code is emailed to the address used at checkout, usually within a few minutes of
payment. Check your spam, junk and promotions folders, and search your inbox for the order
number.

If you signed in to the shop, you can also see your eSIM and its QR code in your account
under your orders or eSIMs.

Still nothing after 15 minutes? Check the email address on your order is right. Our chat can
email the QR code to you again once you confirm your email address, or our support team can
send it.
""",
    ),
    _a(
        "esim.cant-scan",
        "esim",
        "Can't scan or install",
        "The QR code won't scan or the eSIM won't install",
        "qr code, won't scan, invalid, unable to add, cannot add esim, error, failed, couldn't",
        """
Make sure you are connected to Wi-Fi with a good signal, and that you scan the code with the
phone you are installing on, from another screen or a printout. Zoom the code so it fills
most of the frame, and turn up the brightness of the screen showing it.

If you see "Unable to complete cellular plan change", "eSIM cannot be added" or a similar
error, restart the phone and try again. Update your phone to the latest software version.

An error like "This code is no longer valid" usually means the eSIM was already installed
once, on this phone or another one. Check Settings > Cellular (iPhone) or the SIM manager
(Android): it may be installed already. Each eSIM can usually be installed only once.

If the phone says the plan can't be added because it is locked, it is carrier-locked: see "Is
my phone unlocked?".

You can also install by typing the details instead: see "Install your eSIM manually".
""",
    ),
    _a(
        "esim.deleted",
        "esim",
        "eSIM deleted",
        "I deleted my eSIM by mistake",
        "deleted, removed, erased, reinstall, install again, lost esim, reset",
        """
Most eSIMs can only be installed once. If you delete it from your phone, the same QR code
usually can't be used again, and the plan stays on the deleted eSIM.

Contact our support team with your order number. Depending on the network, they can sometimes
send a replacement eSIM, which you install like a new one. Any data left on your plan may or
may not move to the replacement.

To avoid this, never delete an eSIM you still want to use. If you don't need it for a while,
turn it off instead: on iPhone turn off "Turn On This Line" under Settings > Cellular > the
eSIM; on Android turn the eSIM off in the SIM manager. Resetting network settings or erasing
the phone can delete eSIMs too, so read what each reset removes before you confirm.
""",
    ),
    _a(
        "esim.new-phone",
        "esim",
        "New phone",
        "Move my eSIM to a new phone",
        "new phone, transfer, move, switch phone, quick transfer, replace phone, upgrade",
        """
Travel eSIMs usually can't be moved from one phone to another. Install the eSIM on the phone
you will travel with.

If you already installed it and then changed phones, contact our support team with your order
number. Some networks allow a one-time replacement on the new phone; others don't, and you
would need a new eSIM.

Your own carrier's eSIM (your home number) is different: on iPhone you can often move it with
eSIM Quick Transfer when you set up the new iPhone, or later under Settings > Cellular > Add
eSIM > Transfer From Nearby iPhone. On Android, Pixel and Samsung offer a transfer during setup
for carriers that support it. Otherwise ask your carrier.

Do not delete the travel eSIM from the old phone until you know it can be replaced.
""",
    ),
    _a(
        "esim.reuse",
        "esim",
        None,
        "Can I use the same eSIM for another trip?",
        "reuse, again, next trip, keep esim, top up, recharge, same esim",
        """
Many eSIMs can be topped up with another plan while they are still on your phone, so you can
keep the same eSIM for your next trip. Keep it installed (you can turn it off between trips).
Check the plan details or ask us whether your eSIM can be topped up.

If your eSIM can't be topped up, or the plan for your next destination needs a different
network, buy a new eSIM and install it before you go. You can delete an old eSIM once its plan
has ended and you are sure you no longer need it.
""",
    ),
    _a(
        "esim.how-many",
        "esim",
        None,
        "How many eSIMs can I have on one phone?",
        "how many, multiple esims, several esims, store esims, two esims",
        """
Most phones can store several eSIMs (often five to eight or more), but only one or two lines
can be turned on at the same time, depending on the model. iPhone 13 and later can use two
eSIMs at once; earlier models with eSIM use one eSIM plus one physical SIM.

Turn on only the lines you need, choose which one is used for mobile data, and turn the rest
off. Turning an eSIM off does not delete it.
""",
    ),
    _a(
        "esim.physical-sim",
        "esim",
        None,
        "Do I need to remove my normal SIM?",
        "physical sim, keep my number, home sim, sim card, remove sim, whatsapp",
        """
No. Keep your normal SIM in the phone. You can use your home number for calls and texts (for
example to receive bank codes) and the eSIM for mobile data.

To avoid roaming charges from your home carrier, set the eSIM as the line for mobile data and
turn off data roaming for your home SIM, or turn your home line off completely while you are
away. Your home carrier may still charge for calls and texts you make or receive on its line.

Chat apps such as WhatsApp keep working with your usual number, because they are tied to your
account, not to the SIM that provides data.
""",
    ),
    # ============================================================ Activation
    _a(
        "activation.when-starts",
        "activation",
        "Not active",
        "When does my plan start?",
        "start, validity, activation, begins, first connection, countdown, days",
        """
Most plans start when the eSIM first connects to a supported network in the destination, not
when you buy or install it. From then the plan's validity period (for example 7 or 30 days)
runs, whether or not you use data.

Some plans start when the eSIM is installed, or have a date by which they must be activated
(often 30 to 180 days after purchase). The plan details in your order email say which applies.

To make the most of your plan, install it before you go but keep the eSIM turned off, or keep
mobile data on your home SIM, until you arrive.
""",
    ),
    _a(
        "activation.not-active",
        "activation",
        "Not active",
        "My eSIM is installed but not active",
        "not active, not activated, pending, inactive, not working, arrived",
        """
Check that you are in a country your plan covers: an eSIM can only connect, and the plan only
starts, in its destination.

Check the eSIM line is turned on (iPhone: Settings > Cellular > the eSIM > Turn On This Line;
Android: SIM manager > turn the eSIM on), that it is the line chosen for mobile data, and that
data roaming is on for it.

Turn airplane mode on for 15 seconds and off again, or restart the phone. It can take a few
minutes after you land for the phone to find the network.

If you still have no service after that, see "No signal or No Service". If the plan needs an
identity check, it only works once the check is approved: see "Identity check (KYC)".
""",
    ),
    _a(
        "activation.kyc",
        "activation",
        "Identity check",
        "Identity check (KYC): why and how",
        "kyc, identity check, verification, passport, "
        "id, documents, registration, know your customer",
        """
Some countries require mobile networks to know who uses each SIM, so plans for those
destinations need an identity check (KYC, "know your customer") before they work. The plan
details say when this applies.

You will be asked for your name and a photo of your passport or national ID, and sometimes a
selfie, your arrival date or an address in the country. Use a clear photo with all four
corners visible, no glare, and a document that is valid.

Checks are usually approved within minutes, but can take up to 1 to 3 working days. Complete
it before you travel. Until it is approved the eSIM may install but won't connect.

We only use your documents for the check the network requires, and handle them under our
privacy policy. If your check was rejected, the email tells you why; send a new photo or
contact support.
""",
    ),
    _a(
        "activation.kyc-pending",
        "activation",
        "Identity check",
        "My identity check is pending or was rejected",
        "kyc, pending, rejected, declined, verification failed, waiting, identity",
        """
A pending check is waiting for the network's review. Most are done within minutes, some take
up to 1 to 3 working days. You don't need to do anything else; you get an email when it is
approved or if more is needed.

Common reasons for a rejected check: a blurry or cropped photo, glare on the document, an
expired document, a name that doesn't match the order, or a selfie that doesn't match the
photo. Send a new, clear photo of the whole document from the link in your email.

If it has been pending for more than 3 working days, contact our support team with your order
number.
""",
    ),
    # ============================================================ Network and coverage
    _a(
        "network.no-signal",
        "network",
        "No signal",
        "No signal or No Service",
        "no signal, no service, searching, sos only, emergency calls only, no bars, not connecting",
        """
First check that you are in a country your plan covers, and that the eSIM line is turned on.

Turn on data roaming for the eSIM. On iPhone: Settings > Cellular > the eSIM > Data Roaming.
On Samsung: Settings > Connections > Mobile networks > Data roaming. On Pixel: Settings >
Network & internet > SIMs > the eSIM > Roaming. Travel eSIMs almost always roam, so they
need this on even in the country you bought them for.

Turn airplane mode on for 15 seconds and off again, or restart the phone.

Choose the network by hand: turn off automatic network selection (iPhone: Settings > Cellular
> the eSIM > Network Selection; Android: Mobile networks > Network operators) and pick one of
the networks your plan lists.

If you are indoors, in the countryside or underground, move to a place with better coverage.
""",
    ),
    _a(
        "network.no-internet",
        "network",
        "Connects but no internet",
        "I have signal but no internet",
        "no internet, no data, signal but no data, "
        "connected but no internet, apps not loading, lte no data",
        """
Make sure the eSIM is the line used for mobile data. On iPhone: Settings > Cellular > Cellular
Data > choose the eSIM. On Android: SIM manager (or Network & internet > SIMs) > Mobile data >
choose the eSIM. Check mobile data itself is turned on.

Turn on data roaming for the eSIM (see "No signal or No Service" for where to find it).

Check the APN: most eSIMs set it automatically, but if data still doesn't work, enter the APN
from your order email. See "APN settings for your eSIM".

Turn off any VPN, private relay or data saver that may block the connection, then turn
airplane mode on and off, or restart the phone.

If your plan's data is used up, you will have signal but no internet: check your data usage
and top up if needed.
""",
    ),
    _a(
        "network.apn",
        "network",
        "Connects but no internet",
        "APN settings for your eSIM",
        "apn, access point name, mobile data network, apn settings, internet settings, configure",
        """
The APN (access point name) tells your phone how to connect to the network's internet. It is
usually set automatically when the eSIM is installed. Only change it if data doesn't work.
The APN for your eSIM is in your order email or plan details.

On iPhone: Settings > Cellular > the eSIM > Cellular Data Network (or Mobile Data Network),
then type the APN in the Cellular Data APN field. Leave username and password blank unless
your plan gives them.

On Samsung: Settings > Connections > Mobile networks > Access Point Names > choose the eSIM >
Add, enter a name and the APN, save from the menu, then select it.

On Pixel and other Android phones: Settings > Network & internet > SIMs > the eSIM > Access
Point Names > + (add), enter the APN, save, then select it.

After changing the APN, turn airplane mode on and off, or restart the phone.
""",
    ),
    _a(
        "network.wrong-network",
        "network",
        "Wrong network",
        "Choose the right network",
        "wrong network, network selection, operator, "
        "carrier, partner network, manual network, automatic",
        """
Your eSIM uses partner networks in each destination, listed in the plan details. If the phone
picks a network that isn't on the list, or keeps switching, choose one yourself.

On iPhone: Settings > Cellular > the eSIM > Network Selection, turn off Automatic, wait for the
list and tap a supported network.

On Android: Settings > Connections > Mobile networks > Network operators (Samsung) or Settings >
Network & internet > SIMs > the eSIM > turn off "Automatically select network" (Pixel), then
pick a supported network.

If no supported network appears, you may be outside its coverage: move, or turn automatic
selection back on.
""",
    ),
    _a(
        "network.roaming",
        "network",
        None,
        "Data roaming: should it be on?",
        "data roaming, roaming, roaming charges, abroad, travel, turn on roaming",
        """
Yes, for the travel eSIM. Travel eSIMs use partner networks, so the phone sees them as
roaming. Turn data roaming on for the eSIM, or it won't connect. This does not cost extra:
you only use the data in your plan.

To avoid charges from your home carrier, turn data roaming off for your home SIM (or turn
that line off) and make sure the eSIM is the line used for mobile data.

On iPhone: Settings > Cellular > choose each line > Data Roaming. On Android: in the SIM
manager or Mobile networks settings, choose each SIM and set Roaming.
""",
    ),
    _a(
        "network.calls-texts",
        "network",
        "Calls or texts",
        "Can I make calls and send texts with my eSIM?",
        "calls, voice, sms, texts, phone number, "
        "data only, whatsapp, facetime, imessage, receive sms",
        """
Many travel eSIMs are data only: they have no phone number and can't make normal calls or
send SMS. The plan details say whether yours includes minutes and SMS, and whether you get a
local number.

With a data-only eSIM you can still call and message over the internet with apps such as
WhatsApp, FaceTime, iMessage, Telegram, Skype or Teams, and keep your home number active on
your other SIM to receive texts such as bank codes (your home carrier may charge for these).

If your plan includes calls and texts but they don't work, check the eSIM is chosen as the
line for calls and messages (iPhone: Settings > Cellular > Default Voice Line; Android: SIM
manager > Calls / Text messages), and that VoLTE or 4G calling is turned on for it.
""",
    ),
    _a(
        "network.emergency",
        "network",
        "Calls or texts",
        "Emergency calls",
        "emergency, 112, 911, 999, sos, emergency calls",
        """
You can call emergency numbers such as 112 (most of the world), 911 (the Americas) or 999 (UK)
from any phone with signal, even if your eSIM is data only or has no plan left. The phone uses
any network it can find. Don't rely on internet calling apps for emergencies.
""",
    ),
    _a(
        "network.5g",
        "network",
        None,
        "Does my eSIM support 5G?",
        "5g, 4g, lte, 3g, network type, speed, voice and data",
        """
It depends on the plan and the partner network in each country; the plan details list the
network types (for example 4G/LTE or 5G). If 5G is included, your phone also needs to support
5G on that network's bands.

If you have trouble connecting, setting the network type to 4G/LTE (iPhone: Settings >
Cellular > the eSIM > Voice & Data > LTE; Android: Mobile networks > Network mode) often
makes the connection more stable.
""",
    ),
    # ============================================================ Data and speed
    _a(
        "data.slow",
        "data",
        "Slow data",
        "My data is slow",
        "slow, slow data, speed, slow internet, "
        "buffering, throttled, speed limit, fair use, congestion",
        """
Speed depends on the partner network's coverage where you are, how busy it is, and the network
type (5G, 4G, 3G). Indoors, in the countryside or in crowded places speeds can drop.

Try these: turn airplane mode on and off; choose a different supported network by hand (see
"Choose the right network"); set the network type to 4G/LTE or 5G; turn off any VPN; and
restart the phone.

Some plans slow down after a daily or total amount of data (a fair-use limit), and unlimited
plans often have one. Your plan details say if yours does. If you have used most of your data,
check your usage.

If speeds stay very slow in one place, tell us where you are and when it happens so we can
check with the network.
""",
    ),
    _a(
        "data.used-up",
        "data",
        "Data used up",
        "My data ran out",
        "data used up, ran out, no data left, out of data, finished, exhausted, top up",
        """
When the data in your plan is used up, the eSIM stays connected but internet stops (or slows
right down on some plans). You can buy a top-up or a new plan for the same eSIM if it can be
topped up: see "Top up or add more data".

To check what you have used, see "Check how much data I have left". To use less, see "Save
data while travelling".
""",
    ),
    _a(
        "data.stopped",
        "data",
        "Data stopped",
        "Data suddenly stopped working",
        "data stopped, stopped working, was working, suddenly, no internet, expired, ended",
        """
Check whether the plan has ended: either the data is used up or the validity period is over.
Your account or order email shows the plan's dates and data.

If the plan is still running, turn airplane mode on and off, check the eSIM is still the line
for mobile data and data roaming is still on (software updates and travel between countries
can change these), and restart the phone.

If you crossed into another country, check it is covered by your plan. On regional plans the
phone may need a few minutes to find the new network.
""",
    ),
    _a(
        "data.usage",
        "data",
        None,
        "Check how much data I have left",
        "data usage, data left, remaining, balance, how much data, check usage, used",
        """
Your account in our shop shows each eSIM's plan, the data left and the end date, and we email
you when your data is running low.

Your phone also counts data, but only since the counter was last reset, and it may count
slightly differently from the network. On iPhone: Settings > Cellular, then the eSIM's usage.
On Android: Settings > Network & internet > Internet (or SIMs) > the eSIM > App data usage, or
Settings > Connections > Data usage on Samsung. The network's figure is the one that counts.
""",
    ),
    _a(
        "data.save",
        "data",
        None,
        "Save data while travelling",
        "save data, use less data, background, low data mode, data saver, streaming, updates",
        """
Turn on Low Data Mode (iPhone: Settings > Cellular > the eSIM > Data Mode) or Data Saver
(Android: Settings > Network & internet > Data Saver).

Stop automatic app and photo backups, app updates and video autoplay over mobile data, and
download maps, music and films on Wi-Fi before you go out. Video calls and streaming use the
most data: an hour of HD video can use 1 to 3 GB.

Use Wi-Fi when you can, and turn off mobile data for apps you don't need (iPhone: Settings >
Cellular, scroll to the app list; Android: each app's mobile data setting).
""",
    ),
    _a(
        "data.hotspot",
        "data",
        None,
        "Can I share data with a hotspot?",
        "hotspot, tethering, personal hotspot, share data, laptop, wifi hotspot, tablet",
        """
Most plans allow hotspot (tethering), so you can share the eSIM's data with a laptop or tablet.
A few networks block it; the plan details say if yours does. Hotspot use counts towards your
plan's data.

On iPhone the hotspot uses the line chosen for mobile data, so set the eSIM as the Cellular
Data line, then go to Settings > Personal Hotspot. On Android: Settings > Network & internet >
Hotspot & tethering, or Settings > Connections > Mobile Hotspot and Tethering on Samsung.

If devices connect to the hotspot but have no internet, restart the phone, check the APN, and
make sure data works on the phone itself first.
""",
    ),
    # ============================================================ Plans and top-ups
    _a(
        "plan.top-up",
        "plan",
        "Top-up",
        "Top up or add more data",
        "top up, top-up, add data, more data, recharge, extend, buy more, add-on",
        """
If your eSIM can be topped up, buy a top-up in your account or the shop for the same eSIM: you
don't need to install anything new. The new data is added to the eSIM straight away, or when
the current plan ends, as the plan details say.

Top-ups must be for a destination the eSIM covers. If your eSIM can't be topped up, buy a new
eSIM and install it.
""",
    ),
    _a(
        "plan.validity",
        "plan",
        "Renewal",
        "Validity: how long does my plan last?",
        "validity, valid, expiry, expire, days, period, end date, renewal, how long",
        """
Each plan lasts a set number of days (its validity), counted from when it starts, usually the
first connection in the destination. It ends when the days are up or the data is used up,
whichever comes first. Unused data does not carry over once the plan ends.

Most travel plans do not renew by themselves. To keep using the eSIM, buy a top-up or a new
plan before it ends. Your account shows the end date.
""",
    ),
    _a(
        "plan.change",
        "plan",
        "Change plan",
        "Change my plan or destination",
        "change plan, upgrade, bigger plan, different country, change destination, wrong plan",
        """
A plan can't be changed once its eSIM has been installed or used, but you can add a top-up or
buy another plan.

If you bought the wrong plan and haven't installed the eSIM, contact our support team: it may
be possible to cancel it and buy the right one (see "Refunds").

Regional and global plans cover several countries on one eSIM, which helps if you visit more
than one country.
""",
    ),
    _a(
        "plan.choose",
        "plan",
        None,
        "Which plan should I choose?",
        "choose plan, which plan, how much data, regional, global, unlimited, recommendation",
        """
As a rough guide: light use (maps, messages, email) takes about 0.5 to 1 GB a day; social
media and some video, 1 to 2 GB a day; video calls, streaming or hotspot, 2 GB or more a day.

Pick a plan that covers every country you will visit (a regional or global plan if you visit
several), and one that lasts at least as many days as your trip. If you're not sure, choose a
smaller plan you can top up.
""",
    ),
    # ============================================================ Billing and payments
    _a(
        "billing.charged-twice",
        "billing",
        "Charged twice",
        "I was charged twice",
        "charged twice, double charge, duplicate payment, two charges, charged two times",
        """
Sometimes a bank shows a pending authorisation as well as the final charge. The pending one
usually disappears within 3 to 7 working days without you doing anything.

If you see two completed charges for one order, or two orders you didn't mean to place,
contact our support team with both order numbers or the payment dates and amounts. We check
the payments and refund any duplicate.
""",
    ),
    _a(
        "billing.payment-failed",
        "billing",
        "Payment failed",
        "My payment failed",
        "payment failed, declined, card declined, payment error, could not pay, 3d secure",
        """
Check the card details and billing address, and that the card allows online and foreign
payments. Approve the payment in your bank's app if it asks (3-D Secure). Some banks block the
first payment to a new shop; your bank can allow it.

Try again, or use another card or payment method. A failed payment is not taken, though your
bank may show a hold for a few days. If you were charged but got no order email, contact
support with the payment date and amount.
""",
    ),
    _a(
        "billing.invoice",
        "billing",
        "Invoice or receipt",
        "Get an invoice or receipt",
        "invoice, receipt, vat, tax invoice, company invoice, bill, proof of purchase",
        """
Your order email is your receipt. You can also find each order in your account and download
the receipt or invoice there.

If you need a company name or tax number on the invoice, contact our support team with the
order number and the details to add.
""",
    ),
    _a(
        "billing.wrong-amount",
        "billing",
        "Wrong amount",
        "I was charged a different amount",
        "wrong amount, different amount, currency, "
        "exchange rate, fees, conversion, price difference",
        """
If you paid in a different currency from your card's, your bank converts the price and may add
a foreign transaction fee, so the amount on your statement can differ from the shop price.

Check your order email for the price and currency you paid. If the amount we charged is not
the price shown at checkout, contact our support team with the order number.
""",
    ),
    # ============================================================ Refund
    _a(
        "refund.policy",
        "refund",
        None,
        "Refunds: when can I get my money back?",
        "refund, money back, refund policy, cancel, cancellation, return",
        """
You can usually get a refund for an eSIM that hasn't been installed or used. Once an eSIM is
installed or has started using data, it generally can't be refunded, except when it can't
work because of a problem on our side or the network's.

To ask for a refund, contact our support team with your order number and the reason. If the
eSIM didn't work, tell us what happened and what you tried; screenshots of the eSIM's settings
help. Our refund policy in the shop has the full terms.
""",
    ),
    _a(
        "refund.not-used",
        "refund",
        "Not used",
        "Refund for an eSIM I didn't use",
        "refund, not used, not installed, cancelled trip, didn't travel, unused",
        """
If you haven't installed the eSIM, contact our support team with your order number to ask for
a refund. Don't install it while you wait, because an installed eSIM usually can't be
refunded.

Refunds go back to the payment method you used and usually take 5 to 10 working days to show,
depending on your bank.
""",
    ),
    _a(
        "refund.didnt-work",
        "refund",
        "Didn't work",
        "My eSIM didn't work: refund or replacement",
        "refund, didn't work, not working, faulty, replacement, compensation",
        """
First try the steps in "No signal or No Service" and "I have signal but no internet": most
problems are fixed by turning on data roaming, choosing the eSIM for mobile data, or setting
the APN.

If it still doesn't work, contact our support team before your plan ends, with your order
number, the country and city, your phone model, and screenshots of the eSIM's settings. We
check with the network and offer a fix, a replacement eSIM or a refund.
""",
    ),
    _a(
        "refund.mistake",
        "refund",
        "Bought by mistake",
        "I bought the wrong eSIM",
        "wrong esim, bought by mistake, wrong country, wrong plan, duplicate order",
        """
Don't install it. Contact our support team with the order number and what you meant to buy.
An eSIM that hasn't been installed can usually be cancelled and refunded, or swapped for the
right plan.
""",
    ),
    # ============================================================ Account and sign-in
    _a(
        "account.sign-in",
        "account",
        "Can't sign in",
        "I can't sign in",
        "sign in, log in, login, code, sign-in code, one-time code, password, account",
        """
To sign in, enter the email you used for your order on the shop's sign-in page. We email you a
6-digit code; there is no password. The code works for a few minutes.

If the code doesn't arrive, check spam and junk folders, wait a minute and ask for a new code,
and check the email address for typos. Your orders are linked to the email used at checkout.
""",
    ),
    _a(
        "account.change-email",
        "account",
        "Change email",
        "Change my email address",
        "change email, update email, wrong email, new email, email address",
        """
Contact our support team from the email address on your account, or with your order number,
and tell us the new address. For your security we may ask you to confirm you own both
addresses.

If you made a typo at checkout and didn't get your QR code, tell us the order number and the
right address, and we will send it there.
""",
    ),
    # ============================================================ Something else
    _a(
        "other.contact",
        "other",
        None,
        "How to contact support",
        "contact, support, help, agent, person, human, ticket, complaint",
        """
You can chat with us here at any time. Our assistant can check your eSIM, send your QR code
again, and raise a ticket for our support team, who reply by email.

To help us help you faster, tell us your order number, your phone model, the country and city
you are in, and what you have already tried. Screenshots of the eSIM's settings help.

You can reach support over Wi-Fi even if your eSIM has no data.
""",
    ),
    _a(
        "other.wifi-calling",
        "other",
        None,
        "Wi-Fi calling and your home number abroad",
        "wifi calling, home number, abroad, receive calls, otp, bank code, sms abroad",
        """
To receive calls and texts on your home number without roaming charges, many home carriers
offer Wi-Fi calling: calls and texts go over Wi-Fi (or over the eSIM's data) instead of a
roaming network. Turn it on for your home line (iPhone: Settings > Phone > Wi-Fi Calling;
Android: Network & internet > Calls & SMS, or Connections > Wi-Fi Calling) before you travel.
Whether this is free abroad depends on your home carrier.
""",
    ),
    _a(
        "other.reset-network",
        "other",
        None,
        "Reset network settings (last resort)",
        "reset network settings, reset, network reset, still not working, last resort",
        """
If nothing else fixes a connection problem, resetting network settings can help. It clears
saved Wi-Fi networks, Bluetooth pairings and APN settings.

Before you reset, check what the reset removes on your phone: on some phones it can also
remove eSIMs, and a deleted eSIM usually can't be installed again. On iPhone, Settings >
General > Transfer or Reset iPhone > Reset > Reset Network Settings keeps eSIMs (iPhone asks
separately before it erases them). On Android, choose "Reset Wi-Fi, mobile and Bluetooth" and
do not tick "Erase downloaded SIMs" or "Erase eSIMs".

If you're unsure, contact our support team first.
""",
    ),
    _a(
        "other.security",
        "other",
        None,
        "Is an eSIM safe?",
        "safe, security, privacy, hacked, sim swap, data protection",
        """
Yes. An eSIM is downloaded securely from the network, can't be removed and used in another
phone like a plastic card, and is protected by your phone's lock screen. Keep your QR code
private: until the eSIM is installed, anyone with the code could try to install it.
""",
    ),
)

BY_KEY: dict[str, Article] = {a.key: a for a in ARTICLES}


def rows_for(tenant_id: uuid.UUID, actor: str | None = None) -> list[dict[str, Any]]:
    """The library as `service_knowledge` row values for one account (new ids)."""
    return [
        {
            "id": str(uuid.uuid4()),
            "tenant_id": tenant_id,
            "bot_id": None,
            "title": a.title,
            "body": a.body,
            "category": a.category,
            "tags": a.all_tags(),
            "url": None,
            "language": "en",
            "published": True,
            "source": SOURCE,
            "library_key": a.key,
            "uses": 0,
            "helpful": 0,
            "not_helpful": 0,
            "updated_by": actor,
        }
        for a in ARTICLES
    ]


def seed(db: Any, tenant_id: uuid.UUID) -> int:
    """Give a new account the library (nothing is written if it already has library articles)."""
    from sqlalchemy import select

    from app.models import KnowledgeArticle

    have = db.scalar(
        select(KnowledgeArticle.id)
        .where(KnowledgeArticle.tenant_id == tenant_id, KnowledgeArticle.library_key.is_not(None))
        .limit(1)
    )
    if have is not None:
        return 0
    rows = [KnowledgeArticle(**r) for r in rows_for(tenant_id)]
    db.add_all(rows)
    db.flush()
    return len(rows)


def restore(db: Any, tenant_id: uuid.UUID, actor: str | None = None) -> int:
    """Put back library articles the account deleted and refresh the ones nobody edited.

    Articles edited by hand (source "manual") are left alone. Returns how many were added or
    refreshed."""
    from sqlalchemy import select

    from app.models import KnowledgeArticle

    existing = {
        a.library_key: a
        for a in db.scalars(
            select(KnowledgeArticle).where(
                KnowledgeArticle.tenant_id == tenant_id, KnowledgeArticle.library_key.is_not(None)
            )
        )
    }
    n = 0
    for r in rows_for(tenant_id, actor):
        a = existing.get(r["library_key"])
        if a is None:
            db.add(KnowledgeArticle(**r))
            n += 1
        elif a.source == SOURCE and (
            a.title != r["title"]
            or a.body != r["body"]
            or a.category != r["category"]
            or list(a.tags or []) != r["tags"]
        ):
            a.title, a.body, a.category, a.tags = r["title"], r["body"], r["category"], r["tags"]
            a.updated_by = actor
            n += 1
    db.flush()
    return n
