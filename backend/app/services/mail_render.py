"""Email design and wording: the layout model, the automated messages, and rendering.

Message bodies use a small, safe text format (no raw HTML, so an account's wording can never
inject markup or scripts):

    # Heading               a heading line
    blank line              starts a new paragraph
    - item                  bullet list
    **bold**  `code`        inline styles (`code` suits temporary passwords)
    [text](https://...)     a link (http/https or a {{variable}} holding one)
    {{button}}              where the button goes (otherwise after the text)
    {{code}}                alone on a line: the one-time code, large in a box. The message
                            then takes the verification look: a lock picture on top, a
                            centred serif heading and grey text around the code.
    {{usage_bar}}           alone on a line: a bar filled to the {{percent}} variable
    {{name}}                a variable; only the message's listed variables are allowed

Everything is HTML-escaped first; variable values are escaped and inserted last, so a value
can't be read as formatting either.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

HEX = r"^#[0-9A-Fa-f]{6}$"

FONTS: dict[str, tuple[str, str]] = {
    "system": (
        "System (Segoe UI, Roboto, Helvetica)",
        "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
    ),
    "arial": ("Arial", "Arial,Helvetica,sans-serif"),
    "helvetica": ("Helvetica", "Helvetica,Arial,sans-serif"),
    "verdana": ("Verdana", "Verdana,Geneva,sans-serif"),
    "tahoma": ("Tahoma", "Tahoma,Verdana,sans-serif"),
    "trebuchet": ("Trebuchet MS", "'Trebuchet MS',Helvetica,sans-serif"),
    "georgia": ("Georgia", "Georgia,'Times New Roman',serif"),
    "times": ("Times New Roman", "'Times New Roman',Times,serif"),
    "courier": ("Courier New", "'Courier New',Courier,monospace"),
}
FontKey = Literal[
    "system", "arial", "helvetica", "verdana", "tahoma", "trebuchet", "georgia", "times", "courier"
]


class Layout(BaseModel):
    """The look of every email an account sends. Colours left empty follow the branding."""

    show_logo: bool = True
    logo_align: Literal["left", "center", "right"] = "left"
    logo_width: int = Field(default=140, ge=40, le=320)
    header_text: str | None = Field(default=None, max_length=150)
    header_background: str | None = Field(default=None, pattern=HEX)
    header_text_color: str = Field(default="#FFFFFF", pattern=HEX)
    background: str = Field(default="#F1F5F9", pattern=HEX)
    content_background: str = Field(default="#FFFFFF", pattern=HEX)
    text_color: str = Field(default="#1E293B", pattern=HEX)
    heading_color: str | None = Field(default=None, pattern=HEX)
    link_color: str | None = Field(default=None, pattern=HEX)
    button_color: str | None = Field(default=None, pattern=HEX)
    button_text_color: str = Field(default="#FFFFFF", pattern=HEX)
    button_shape: Literal["square", "rounded", "pill"] = "rounded"
    font_family: FontKey = "system"
    font_size: int = Field(default=15, ge=12, le=20)
    heading_size: int = Field(default=22, ge=16, le=32)
    line_height: float = Field(default=1.6, ge=1.2, le=2.0)
    content_width: int = Field(default=600, ge=480, le=720)
    corner_radius: int = Field(default=8, ge=0, le=24)
    footer_text: str = Field(default="{{platform_name}}\n{{support_email}}", max_length=1000)
    footer_background: str | None = Field(default=None, pattern=HEX)
    footer_text_color: str = Field(default="#64748B", pattern=HEX)
    footer_font_size: int = Field(default=13, ge=10, le=16)
    below_footer_text: str = Field(
        default="You received this email because you have an account on {{platform_name}}.",
        max_length=1000,
    )


# Layout texts that read in the recipient's language while left at their default.
LOCALIZED_LAYOUT_FIELDS = ("footer_text", "below_footer_text")

LAYOUT_VARIABLES = ("platform_name", "account_name", "support_email", "year", "login_url")


@dataclass(frozen=True)
class TemplateDef:
    key: str
    name: str
    description: str
    subject: str
    body: str
    button_label: str | None
    button_url: str | None  # the variable that holds the button link
    variables: tuple[str, ...]
    # Marketing: needs the customer's consent, carries an unsubscribe link (services/engagement).
    marketing: bool = False


_COMMON = ("name", "email", "platform_name", "account_name", "login_url", "support_email")
# Emails to a shop's customers (sent in the name and branding of the account that sold).
_CUSTOMER = ("name", "email", "platform_name", "account_name", "support_email", "shop_name",
             "order_number", "plan_name", "data", "validity_days", "service")  # fmt: skip
# Automatic emails that guide and win back a shop's customers (services/engagement.py).
_ENGAGE = ("name", "email", "platform_name", "account_name", "support_email", "shop_name",
           "link_url")  # fmt: skip
_ENGAGE_PLAN = (*_CUSTOMER, "end_date", "iccid", "link_url")
# Emails to a shop's MVNO subscriber.
_MVNO = ("name", "email", "platform_name", "account_name", "support_email", "shop_name",
         "subscription_number", "plan_name", "allowance", "term", "phone_number", "iccid",
         "amount", "end_date", "card", "account_url")  # fmt: skip
# Support ticket emails to a shop's customer.
_TICKET = ("name", "email", "platform_name", "account_name", "support_email", "shop_name",
           "ticket_number", "ticket_subject", "status", "message", "ticket_url")  # fmt: skip

TEMPLATES: tuple[TemplateDef, ...] = (
    TemplateDef(
        "welcome_user",
        "New user",
        "Sent when someone creates a user account. Contains the temporary password.",
        "Your {{platform_name}} account is ready",
        "# Welcome, {{name}}\n\nAn account has been created for you on {{platform_name}}"
        " ({{account_name}}).\n\n- Email: **{{email}}**\n- Temporary password: "
        "`{{temporary_password}}`\n\nYou'll be asked to choose your own password when you first"
        " sign in.\n\n{{button}}\n\nIf you weren't expecting this, you can ignore this email.",
        "Sign in",
        "login_url",
        (*_COMMON, "temporary_password", "invited_by"),
    ),
    TemplateDef(
        "welcome_user_code",
        "New user (signs in with a code)",
        "Sent when someone creates a user who signs in with a code by email instead of a password.",
        "Your {{platform_name}} account is ready",
        "# Welcome, {{name}}\n\nAn account has been created for you on {{platform_name}}"
        " ({{account_name}}).\n\nYou don't need a password. To sign in, enter **{{email}}** on"
        " the sign-in page and choose **Email me a code**. We'll send a one-time code to this"
        " address.\n\n{{button}}\n\nIf you weren't expecting this, you can ignore this email.",
        "Sign in",
        "login_url",
        (*_COMMON, "invited_by"),
    ),
    TemplateDef(
        "password_reset",
        "Password reset by an admin",
        "Sent when an admin resets a user's password. Contains the new temporary password.",
        "Your {{platform_name}} password was reset",
        "# Password reset\n\nHello {{name}}, an administrator reset your password.\n\n"
        "Temporary password: `{{temporary_password}}`\n\nChoose a new password when you sign"
        " in. You were signed out on all devices.\n\n{{button}}",
        "Sign in",
        "login_url",
        (*_COMMON, "temporary_password"),
    ),
    TemplateDef(
        "mfa_reset",
        "Two-factor reset",
        "Sent when an admin removes a user's two-factor authentication.",
        "Two-factor authentication was reset",
        "# Two-factor authentication reset\n\nHello {{name}}, an administrator removed two-factor"
        " authentication from your account. You'll be asked to set it up again at your next sign"
        " in.\n\nIf you didn't ask for this, contact {{support_email}} straight away.\n\n"
        "{{button}}",
        "Sign in",
        "login_url",
        _COMMON,
    ),
    TemplateDef(
        "sign_in_code",
        "Sign-in code",
        "Sent when a user who signs in with an email code needs one. Contains a 6-digit code.",
        "{{code}} is your {{platform_name}} sign-in code",
        "# Use verification code to continue\n\nEnter this verification code where you first"
        " tried to sign in\n\n{{code}}\n\nIt works once and expires in"
        " {{minutes}} minutes. If you didn't just try to sign in, change your password and"
        " contact {{support_email}}.",
        None,
        None,
        (*_COMMON, "code", "minutes"),
    ),
    TemplateDef(
        "account_suspended",
        "Account suspended",
        "Sent to the users of an account when it is suspended.",
        "{{account_name}} has been suspended",
        "# Account suspended\n\nHello {{name}}, the account **{{account_name}}** on"
        " {{platform_name}} has been suspended. Sign-in and API access are paused.\n\n"
        "Questions? Contact {{support_email}}.",
        None,
        None,
        _COMMON,
    ),
    TemplateDef(
        "account_reactivated",
        "Account reactivated",
        "Sent to the users of an account when it is active again.",
        "{{account_name}} is active again",
        "# Welcome back\n\nHello {{name}}, the account **{{account_name}}** is active again."
        " You can sign in as usual.\n\n{{button}}",
        "Sign in",
        "login_url",
        _COMMON,
    ),
    TemplateDef(
        "live_api_approved",
        "Live API approved",
        "Sent to an account's API managers when live API access is approved.",
        "Live API access approved for {{account_name}}",
        "# Live API access approved\n\nHello {{name}}, **{{account_name}}** can now create live"
        " API keys. Live keys place real orders, so keep them in your server's secret store.\n\n"
        "{{button}}",
        "Open API access",
        "api_url",
        (*_COMMON, "api_url"),
    ),
    TemplateDef(
        "api_key_created",
        "Live API key created",
        "Security notice to an account's API managers when a live API key is created.",
        "A live API key was created",
        "# New live API key\n\nHello {{name}}, a live API key named **{{key_name}}** was created"
        " for {{account_name}} by {{created_by}}.\n\nIf this wasn't expected, revoke it now.\n\n"
        "{{button}}",
        "Review API keys",
        "api_url",
        (*_COMMON, "api_url", "key_name", "created_by"),
    ),
    TemplateDef(
        "api_key_changed",
        "API key changed",
        "Security notice to an account's API managers when a Production key is replaced, stopped,"
        " switched on again or revoked, or its limits change.",
        "API key {{key_name}}: {{change}}",
        "# A Production API key was changed\n\nHello {{name}}, {{changed_by}} changed the"
        " {{api_name}} key **{{key_name}}** of {{account_name}}: **{{change}}**.\n\nIf this"
        " wasn't expected, stop the key now and change your password.\n\n{{button}}",
        "Review API keys",
        "api_url",
        (*_COMMON, "api_url", "key_name", "api_name", "change", "changed_by"),
    ),
    TemplateDef(
        "api_key_blocked",
        "API key: calls blocked",
        "Sent to an account's API managers, at most once a day per key, when a Production key is"
        " used from an address or website that isn't on its list, or reaches its daily limit.",
        "Calls blocked for API key {{key_name}}",
        "# Calls were blocked\n\nHello {{name}}, {{count}} calls with the {{api_name}} key"
        " **{{key_name}}** of {{account_name}} were blocked: **{{reason}}**. The last one came"
        " from {{ip}}.\n\nIf that isn't your system, someone else may have the key: replace it."
        "\n\n{{button}}",
        "Review API keys",
        "api_url",
        (*_COMMON, "api_url", "key_name", "api_name", "count", "reason", "ip"),
    ),
    TemplateDef(
        "api_key_expiring",
        "API key about to expire",
        "Sent to an account's API managers 14 days and 3 days before a Production key expires.",
        "API key {{key_name}} expires in {{days}} days",
        "# Replace this key soon\n\nHello {{name}}, the {{api_name}} key **{{key_name}}** of"
        " {{account_name}} expires on {{date}}. After that its calls are refused.\n\nRoll the key"
        " to get a new one. The old one can keep working for up to 7 days while you change it."
        "\n\n{{button}}",
        "Roll the key",
        "api_url",
        (*_COMMON, "api_url", "key_name", "api_name", "days", "date"),
    ),
    TemplateDef(
        "login_code",
        "Login code",
        "Sent when a user chooses to sign in with a code by email instead of a password."
        " Contains a 6-digit code.",
        "{{code}} is your {{platform_name}} login code",
        "# Use verification code to continue\n\nEnter this verification code where you first"
        " tried to sign in\n\n{{code}}\n\nIt works once and expires in"
        " {{minutes}} minutes. Don't share it with anyone; we will never ask you for it.\n\n"
        "If you didn't just try to sign in, you can ignore this email. Someone may have typed"
        " your address by mistake.",
        None,
        None,
        (*_COMMON, "code", "minutes"),
    ),
    TemplateDef(
        "data_cleanup_code",
        "Fresh start code",
        "Sent to a Super Admin who asks to clear test data (Database server > Fresh start)."
        " Contains a 6-digit code.",
        "{{code}} is your code to clear data on {{platform_name}}",
        "# Confirm the data cleanup\n\nHello {{name}}, you asked to clear data on"
        " {{platform_name}} for a fresh start. Type this code to confirm:\n\n**`{{code}}`**\n\n"
        "It works once and expires in {{minutes}} minutes.\n\nIf this wasn't you, don't share"
        " the code: change your password and contact {{support_email}} straight away.",
        None,
        None,
        (*_COMMON, "code", "minutes"),
    ),
    TemplateDef(
        "new_device_code",
        "New device code",
        "Sent when someone signs in with the right password from a browser the person never"
        " used (Settings > Security > New device check). Contains a 6-digit code.",
        "{{code}} confirms your {{platform_name}} sign-in on a new device",
        "# Confirm it's you\n\nSomeone signed in to your account from a new device or place:"
        " **{{device}}**, {{place}}.\n\nIf that was you, enter this code to continue\n\n"
        "{{code}}\n\nIt works once and expires in {{minutes}} minutes.\n\nIf it wasn't you,"
        " don't share the code. Your password is known to someone else: change it, and contact"
        " {{support_email}}.",
        None,
        None,
        (*_COMMON, "code", "minutes", "device", "place", "ip", "time"),
    ),
    TemplateDef(
        "new_device_sign_in",
        "Was this you? (new device)",
        "Sent when the person signs in from a new device or country, with a link to lock the"
        " account at once (Settings > Security > New device check).",
        "New sign-in to {{platform_name}} from {{device}}",
        "# Was this you?\n\nHello {{name}}, your account was just signed in to from a new"
        " device or place.\n\n- **Device:** {{device}}\n- **Where:** {{place}}"
        " ({{ip}})\n- **When:** {{time}}\n\nIf this was you, there's nothing to do.\n\n"
        "If it wasn't, lock your account now. Everyone signed in is signed out and nobody can"
        " sign in until an administrator resets your password.\n\n{{button}}",
        "Lock my account",
        "lock_url",
        (*_COMMON, "device", "place", "ip", "time", "lock_url"),
    ),
    TemplateDef(
        "sign_in_alert",
        "Sign-in alert",
        "Sent on every sign-in, when sign-in alerts are on (Settings > Security), with a link"
        " to lock the account.",
        "You signed in to {{platform_name}}",
        "# New sign-in\n\nHello {{name}}, your account was just signed in to.\n\n"
        "- **Device:** {{device}}\n- **Where:** {{place}} ({{ip}})\n- **When:** {{time}}"
        "\n\nIf this wasn't you, lock your account now: everyone is signed out and nobody can"
        " sign in until an administrator resets your password.\n\n{{button}}",
        "Lock my account",
        "lock_url",
        (*_COMMON, "device", "place", "ip", "time", "lock_url"),
    ),
    TemplateDef(
        "db_alert",
        "Database alert",
        "Sent to the platform's admins when the database breaks an alert rule.",
        "Database alert ({{severity}}): {{alert}}",
        "# Database alert\n\nHello {{name}}, the {{platform_name}} database needs a look:\n\n"
        "**{{alert}}**\n\nSeverity: {{severity}}. The control panel shows what is behind it.\n\n"
        "{{button}}",
        "Open the database panel",
        "panel_url",
        (*_COMMON, "alert", "severity", "panel_url"),
    ),
    TemplateDef(
        "automation_alert",
        "Automation: new issue",
        "Sent to the people who can see the monitoring agents (and any extra addresses in Agent"
        " settings) when an agent finds a new issue at or above the chosen severity.",
        "{{agent}} agent: {{issue}}",
        "# Your agents found an issue\n\nHello {{name}}, the **{{agent}}** agent of"
        " {{account_name}} found a new {{severity}} issue:\n\n**{{issue}}**\n\n{{more}}\n\n"
        "{{button}}",
        "Open the issues",
        "issues_url",
        (*_COMMON, "agent", "issue", "severity", "more", "issues_url"),
    ),
    TemplateDef(
        "automation_sales_report",
        "Automation: daily SIM sales",
        "Sent once a day by the Daily SIM sales agent to the addresses in its settings (and the"
        " people who can see the agents, if chosen): SIMs sold by the account and its partners.",
        "{{account_name}}: {{sims}} SIMs sold on {{day}}",
        "# Daily SIM sales\n\nHello {{name}}, here is what **{{account_name}}** and its partners"
        " sold on **{{day}}** ({{period}}).\n\n- SIMs sold: **{{sims}}**\n- Plans added to"
        " eSIMs customers already have: **{{plans_added}}**\n- Takings: **{{takings}}**\n\n"
        "{{breakdown}}\n\n{{button}}",
        "Open the report",
        "report_url",
        (*_COMMON, "day", "period", "sims", "plans_added", "takings", "breakdown", "report_url"),
    ),
    TemplateDef(
        "wallet_low",
        "Wallet balance low",
        "Sent to an account on wallet billing (its billing contact and the users who can see the"
        " wallet) when what is left drops below its alert level.",
        "Your {{platform_name}} wallet is running low",
        "# Wallet balance low\n\nHello {{name}}, the prepaid wallet of **{{account_name}}** is"
        " down to **{{available}}**, below the alert level of {{threshold}}.\n\nEach sale is paid"
        " from this wallet. Top it up soon so your shop and API keep selling without a break.\n\n"
        "{{button}}",
        "Open the wallet",
        "wallet_url",
        (*_COMMON, "available", "balance", "threshold", "wallet_url"),
    ),
    TemplateDef(
        "wallet_paused",
        "Wallet empty, sales paused",
        "Sent to an account on wallet billing when its wallet no longer covers the next sale, so"
        " new sales are turned away until it is topped up.",
        "Sales are paused: your {{platform_name}} wallet needs a top-up",
        "# Sales are paused\n\nHello {{name}}, the prepaid wallet of **{{account_name}}** has"
        " **{{available}}** left, which doesn't cover the next sale. New SIM sales are paused until"
        " it is topped up. Your customers only see that the"
        " plan is temporarily unavailable.\n\nOnce the wallet is topped up, sales start again by"
        " themselves.\n\n{{button}}",
        "Open the wallet",
        "wallet_url",
        (*_COMMON, "available", "balance", "threshold", "wallet_url"),
    ),
    TemplateDef(
        "wallet_low_below",
        "Wallet of an account below running low",
        "Sent to the users who top up wallets when the wallet of an account below drops below its"
        " warning limit.",
        "{{partner_name}}'s wallet is running low",
        "# A wallet needs a top-up soon\n\nHello {{name}}, the prepaid wallet of"
        " **{{partner_name}}** is down to **{{available}}**, below its warning limit of"
        " {{threshold}}.\n\nEach of its sales is paid from this wallet. When it runs out, its plans"
        " are hidden from its shop until the wallet is topped up.\n\n{{button}}",
        "Top up the wallet",
        "wallet_url",
        (*_COMMON, "partner_name", "available", "balance", "threshold", "wallet_url"),
    ),
    TemplateDef(
        "wallet_paused_below",
        "Wallet of an account below empty",
        "Sent to the users who top up wallets when the wallet of an account below runs out and its"
        " sales are paused.",
        "{{partner_name}}'s wallet is empty: sales paused",
        "# A wallet needs a top-up\n\nHello {{name}}, the prepaid wallet of **{{partner_name}}**"
        " has **{{available}}** left, which doesn't cover its next sale. Its new SIM sales are"
        " paused until the wallet is topped up.\n\n{{button}}",
        "Top up the wallet",
        "wallet_url",
        (*_COMMON, "partner_name", "available", "balance", "wallet_url"),
    ),
    TemplateDef(
        "wallet_topped_up",
        "Wallet topped up",
        "Receipt sent to an account on wallet billing when money is added to its wallet.",
        "{{amount}} added to your {{platform_name}} wallet",
        "# Wallet topped up\n\nHello {{name}}, **{{amount}}** was added to the prepaid wallet of"
        " **{{account_name}}**.\n\n- New balance: **{{balance}}**\n- Reference: {{reference}}\n\n"
        "{{button}}",
        "Open the wallet",
        "wallet_url",
        (*_COMMON, "amount", "balance", "reference", "wallet_url"),
    ),
    TemplateDef(
        "customer_order",
        "Customer: order received",
        "Sent to a shop's customer as soon as their payment goes through: the order and what"
        " happens next.",
        "Your {{shop_name}} order {{order_number}}",
        "# Thank you for your order\n\nHello {{name}}, we've received your payment for"
        " **{{plan_name}}**.\n\n- Order: **{{order_number}}**\n- Plan: {{plan_name}}"
        " ({{data}}, {{validity_days}} days)\n- Paid: **{{total}}**\n\n{{next_step}}\n\n"
        "{{button}}\n\nQuestions? Reply to this email or write to {{support_email}}.",
        "View your order",
        "order_url",
        (*_CUSTOMER, "total", "next_step", "order_url"),
    ),
    TemplateDef(
        "customer_esim",
        "Customer: your eSIM is ready",
        "Sent to a shop's customer when an eSIM is issued for their plan: the QR code to scan and"
        " the codes to type in by hand.",
        "Your eSIM for {{plan_name}} is ready",
        "# Your eSIM is ready\n\nHello {{name}}, here is the eSIM for your **{{plan_name}}** plan"
        " ({{data}}, {{validity_days}} days). Scan this QR code with the phone you'll use:\n\n"
        "{{qr_code}}\n\nOn an iPhone you can also tap the button to install it.\n\n{{button}}\n\n"
        "Can't scan? Enter these by hand:\n\n- SM-DP+ address: `{{smdp_address}}`\n"
        "- Activation code: `{{matching_id}}`\n- ICCID: {{iccid}}\n\nInstall it before you"
        " travel, while you're on Wi-Fi. Your plan's validity starts when it first connects to a"
        " network. Order {{order_number}}.",
        "Install on iPhone",
        "install_url",
        (
            *_CUSTOMER,
            "qr_code",
            "activation_code",
            "smdp_address",
            "matching_id",
            "iccid",
            "install_url",
        ),
    ),
    TemplateDef(
        "customer_esim_delayed",
        "Customer: we're working on your eSIM",
        "Sent to a shop's customer when they paid for a new eSIM and it couldn't be issued at"
        " once (for example none was in stock): we're on it and they'll get it shortly.",
        "We're getting your eSIM ready (order {{order_number}})",
        "# We're working on your eSIM\n\nHello {{name}}, thank you for your order. Your payment"
        " for **{{plan_name}}** went through and your plan is safe.\n\nWe're getting your eSIM"
        " ready and you'll receive it by email shortly, usually within {{wait}}. There's nothing"
        " you need to do in the meantime.\n\n- Order: **{{order_number}}**\n- Plan:"
        " {{plan_name}}\n\n{{button}}\n\nQuestions? Reply to this email or write to"
        " {{support_email}}.",
        "View your order",
        "order_url",
        (*_CUSTOMER, "wait", "order_url"),
    ),
    TemplateDef(
        "customer_how_to",
        "Customer: how to use your eSIM",
        "Sent after the eSIM email (when switched on in Customers > Data settings): how to"
        " install and switch on the eSIM, and what to do if it doesn't connect.",
        "How to use your {{plan_name}} eSIM",
        "# Getting connected\n\nHello {{name}}, a few tips to get the most from your"
        " **{{plan_name}}** eSIM.\n\n**Before you travel**\n\n- Install the eSIM from our"
        " previous email while you have Wi-Fi.\n- Give it a name you'll recognise, like"
        ' "Travel".\n\n**When you arrive**\n\n- Switch the eSIM on and choose it for mobile'
        " data.\n- Turn on **data roaming** for the eSIM.\n- Keep your usual SIM on for calls and"
        " texts if you like, but switch its data off to avoid charges.\n\n{{service_tips}}\n\n"
        "**Not connecting?** Restart your phone, check data roaming is on, and pick a network by"
        " hand in the mobile network settings. Still stuck? Write to {{support_email}} with your"
        " order number {{order_number}}.",
        None,
        None,
        (*_CUSTOMER, "service_tips", "iccid"),
    ),
    # ------------------------------------------------ engagement (Customers > Engagement)
    TemplateDef(
        "customer_welcome",
        "Engagement: welcome",
        "Sent when someone signs up in the shop for the first time.",
        "Welcome to {{shop_name}}, {{name}}",
        "# Welcome, {{name}}\n\nYour {{shop_name}} account is ready. From now on, getting"
        " connected abroad takes about two minutes.\n\n- **Pick a plan** for the country or"
        " region you're visiting\n- **Install your eSIM** by scanning one QR code\n- **Land"
        " connected**, with no shop to find and no SIM to swap\n\n{{button}}\n\nYour plans, eSIMs"
        " and receipts stay in your account, so you can always find them again.\n\nQuestions?"
        " Write to {{support_email}}. We're happy to help.",
        "Browse plans",
        "link_url",
        _ENGAGE,
    ),
    TemplateDef(
        "customer_activated",
        "Engagement: plan activated",
        "Sent when a plan starts: how much data it holds and when it ends.",
        "You're connected: {{plan_name}} is active",
        "# You're connected\n\nHello {{name}}, your **{{plan_name}}** plan is now active.\n\n"
        "- Data: **{{data}}**\n- Valid until: **{{end_date}}**\n\nKeep data roaming switched on"
        " for this eSIM, and keep your usual SIM's data off to avoid extra charges.\n\n"
        "{{button}}\n\nSomething not working? Write to {{support_email}}.",
        "View my plan",
        "link_url",
        _ENGAGE_PLAN,
    ),
    TemplateDef(
        "customer_arrived",
        "Engagement: arrived at the destination",
        "Sent when a plan is first used in one of its countries.",
        "Welcome to {{country}}. You're online",
        "# Welcome to {{country}}\n\nHello {{name}}, your **{{plan_name}}** plan just connected"
        " in {{country}}. You're all set.\n\n- Data: **{{data}}**\n- Valid until:"
        " **{{end_date}}**\n\n**Make it last**\n\n- Download maps and shows on Wi-Fi\n- Turn off"
        " automatic app updates on mobile data\n- Slow connection? Switch flight mode on and off"
        " once\n\n{{button}}\n\nEnjoy your trip. If you need us, write to {{support_email}}.",
        "View my plan",
        "link_url",
        (*_ENGAGE_PLAN, "country"),
    ),
    TemplateDef(
        "customer_usage",
        "Engagement: data running low",
        "Sent when a customer passes the share of their data you choose.",
        "You've used {{percent}}% of your {{plan_name}} data",
        "# {{percent}}% of your data is used\n\nHello {{name}}, here is where your"
        " **{{plan_name}}** plan stands.\n\n{{usage_bar}}\n\n- Used: **{{used}}** of {{data}}\n"
        "- Left: **{{left}}**\n- Valid until: {{end_date}}\n\nAdd a new plan before it runs out"
        " and stay online without a break.\n\n{{button}}\n\nUsage reaches us from the network"
        " with some delay, so the real figure can be a little higher.",
        "Add more data",
        "link_url",
        (*_ENGAGE_PLAN, "percent", "used", "left", "usage_bar"),
    ),
    TemplateDef(
        "customer_used_up",
        "Engagement: data used up",
        "Sent when a customer has used all the data of their plan.",
        "Your {{plan_name}} data is used up",
        "# Your data is used up\n\nHello {{name}}, you've used all **{{data}}** of your"
        " **{{plan_name}}** plan.\n\n{{usage_bar}}\n\nStill travelling? Pick a new plan and"
        " you'll be back online in a couple of minutes.\n\n{{button}}\n\nQuestions? Write to"
        " {{support_email}}.",
        "Get a new plan",
        "link_url",
        (*_ENGAGE_PLAN, "percent", "used", "left", "usage_bar"),
    ),
    TemplateDef(
        "customer_expiring",
        "Engagement: plan about to end",
        "Sent shortly before a plan's last day.",
        "Your {{plan_name}} plan ends on {{end_date}}",
        "# Your plan ends soon\n\nHello {{name}}, your **{{plan_name}}** plan ends on"
        " **{{end_date}}**.\n\nStaying longer? Get your next plan now, and use it when this one"
        " ends.\n\n{{button}}\n\nHeading home? There's nothing you need to do.",
        "Stay connected",
        "link_url",
        _ENGAGE_PLAN,
    ),
    TemplateDef(
        "customer_expired",
        "Engagement: plan ended",
        "Sent when a plan's validity ends.",
        "Your {{plan_name}} plan has ended",
        "# Your plan has ended\n\nHello {{name}}, your **{{plan_name}}** plan ended on"
        " {{end_date}}. Thank you for travelling with {{shop_name}}.\n\nStill away, or already"
        " planning the next trip? Your next plan is a few taps away.\n\n{{button}}\n\nYou can now"
        " switch data roaming off for this eSIM.",
        "Browse plans",
        "link_url",
        _ENGAGE_PLAN,
    ),
    TemplateDef(
        "customer_unused",
        "Engagement: plan not used yet",
        "Reminder to a customer who bought a plan and hasn't used it.",
        "Your {{plan_name}} plan is waiting for you",
        "# Your plan is ready when you are\n\nHello {{name}}, you bought **{{plan_name}}**"
        " ({{data}}, {{validity_days}} days) and haven't used it yet. Your days only start"
        " counting when it first connects, so nothing is lost.\n\n**Get ready in two minutes**"
        "\n\n- Install the eSIM while you're on Wi-Fi\n- When you land, choose it for mobile data"
        "\n- Turn on data roaming for it\n\n{{button}}\n\nStuck on a step? Write to"
        " {{support_email}} with order number {{order_number}} and we'll sort it out together.",
        "Open my order",
        "link_url",
        _ENGAGE_PLAN,
    ),
    TemplateDef(
        "customer_checkout_left",
        "Engagement: checkout left unfinished",
        "Sent to someone who agreed to news, started to buy a plan and didn't pay.",
        "Still thinking about {{plan_name}}?",
        "# You were almost there\n\nHello {{name}}, you picked **{{plan_name}}** ({{data}},"
        " {{validity_days}} days) but didn't finish your order.\n\nIt takes one more minute, and"
        " your eSIM arrives by email.\n\n**{{offer}}**\n\n{{button}}\n\nDid something go wrong"
        " with the payment? Write to {{support_email}} and we'll help.",
        "Finish my order",
        "link_url",
        (*_CUSTOMER, "offer", "link_url"),
        marketing=True,
    ),
    TemplateDef(
        "customer_first_plan",
        "Engagement: signed up, nothing bought yet",
        "Sent to someone who signed up and hasn't bought a plan.",
        "Your first trip with {{shop_name}}",
        "# Where to next?\n\nHello {{name}}, your {{shop_name}} account is ready and waiting for"
        " its first trip.\n\n- Choose where you're going\n- Get your eSIM by email\n- Land with"
        " data already working\n\n**{{offer}}**\n\n{{button}}",
        "Find my plan",
        "link_url",
        (*_ENGAGE, "offer"),
        marketing=True,
    ),
    TemplateDef(
        "customer_miss_you",
        "Engagement: hasn't signed in for a while",
        "Sent to a customer who hasn't signed in to the shop for the days you choose.",
        "It's been a while, {{name}}",
        "# It's been a while\n\nHello {{name}}, we haven't seen you at {{shop_name}} for some"
        " time. Your account, eSIMs and receipts are where you left them, and there may be new"
        " destinations since your last visit.\n\n**{{offer}}**\n\n{{button}}",
        "See what's new",
        "link_url",
        (*_ENGAGE, "offer"),
        marketing=True,
    ),
    TemplateDef(
        "customer_win_back",
        "Engagement: hasn't bought for a while",
        "Sent to a customer whose last purchase was the days you choose ago.",
        "Planning your next trip, {{name}}?",
        "# Ready for the next one?\n\nHello {{name}}, it's been a while since your last trip with"
        " {{shop_name}}. Wherever you go next, you can land connected again.\n\n**{{offer}}**"
        "\n\n{{button}}\n\nYou already know how it works: choose, install, go.",
        "Plan my next trip",
        "link_url",
        (*_ENGAGE, "plan_name", "offer"),
        marketing=True,
    ),
    TemplateDef(
        "customer_feedback",
        "Engagement: how was it?",
        "Sent after a plan ends, to ask how it went.",
        "How was {{plan_name}}?",
        "# How did it go?\n\nHello {{name}}, we hope **{{plan_name}}** kept you connected. Two"
        " minutes of your time help us, and other travellers.\n\n{{button}}\n\nPrefer to tell us"
        " directly? Just reply to this email. We read every answer.",
        "Leave a review",
        "link_url",
        _ENGAGE_PLAN,
        marketing=True,
    ),
    TemplateDef(
        "customer_birthday",
        "Engagement: birthday",
        "Sent on a customer's birthday (when the shop asks for the date of birth).",
        "Happy birthday, {{name}}",
        "# Happy birthday, {{name}}\n\nEveryone at {{shop_name}} wishes you a wonderful day, and"
        " a year with plenty of good trips in it.\n\n**{{offer}}**\n\n{{button}}",
        "Treat yourself to a trip",
        "link_url",
        (*_ENGAGE, "offer"),
        marketing=True,
    ),
    TemplateDef(
        "customer_kyc_rejected",
        "Customer: identity check not passed",
        "Sent to a shop's customer when their identity check is rejected and the eSIM can't be"
        " issued.",
        "We couldn't verify your details for order {{order_number}}",
        "# We couldn't verify your details\n\nHello {{name}}, we're sorry: we couldn't confirm"
        " your identity for order **{{order_number}}** ({{plan_name}}), so we can't issue the"
        " eSIM.\n\n{{reason}}\n\nReply to this email or write to {{support_email}} and we'll"
        " help you sort it out.",
        None,
        None,
        (*_CUSTOMER, "reason"),
    ),
    TemplateDef(
        "customer_ticket_opened",
        "Customer: support ticket opened",
        "Sent to a shop's customer when a support ticket is opened for them (from the chatbot,"
        " their own form, or by your team): the ticket number and a link to follow it.",
        "We've got your request {{ticket_number}}",
        "# We're on it\n\nHello {{name}}, thanks for getting in touch. We've opened ticket"
        " **{{ticket_number}}** for you:\n\n> {{ticket_subject}}\n\nOur team will reply as soon"
        " as possible. You can follow the ticket, add details or answer us from its page."
        "\n\n{{button}}",
        "View your ticket",
        "ticket_url",
        _TICKET,
    ),
    TemplateDef(
        "customer_ticket_reply",
        "Customer: reply on a support ticket",
        "Sent to a shop's customer when your team replies on their support ticket.",
        "Re: {{ticket_subject}} [{{ticket_number}}]",
        "# A reply to your request\n\nHello {{name}},\n\n{{message}}\n\nYou can answer"
        " from the ticket's page.\n\n{{button}}",
        "Answer on the ticket",
        "ticket_url",
        _TICKET,
    ),
    TemplateDef(
        "customer_ticket_resolved",
        "Customer: support ticket solved",
        "Sent to a shop's customer when their support ticket is marked solved: what was done"
        " and a link to rate the help (or reopen the ticket).",
        "Solved: {{ticket_subject}} [{{ticket_number}}]",
        "# Your request is solved\n\nHello {{name}}, we've solved ticket"
        " **{{ticket_number}}**:\n\n{{message}}\n\nHow did we do? Rate the help in one click"
        " on the ticket's page. If the problem isn't gone, just answer there and we'll pick it"
        " up again.\n\n{{button}}",
        "Rate the help",
        "ticket_url",
        _TICKET,
    ),
    TemplateDef(
        "customer_login_code",
        "Customer: sign-in code",
        "Sent when a shop's customer signs in or creates an account on the shop: the one-time"
        " code to type in. Only the code is needed; keep {{code}} in the message.",
        "{{code}} is your {{shop_name}} sign-in code",
        "# Use verification code to continue\n\nEnter this verification code where you first"
        " tried to sign in\n\n{{code}}\n\nIt works once, for {{minutes}}"
        " minutes. In your account you can see your eSIMs and plans, buy another plan and look"
        " back at your orders.\n\nIf you didn't ask for this code, you can ignore this email:"
        " nobody can sign in without it.",
        None,
        None,
        ("email", "platform_name", "account_name", "support_email", "shop_name", "code", "minutes"),
    ),
    TemplateDef(
        "partner_stock_withdrawn",
        "Partner: SIM stock withdrawn",
        "Sent to a partner's admins when the account above takes back SIMs still available in"
        " the partner's stock, if that account ticks the box to tell them: how many, which"
        " SIMs and the remarks given.",
        "{{quantity}} SIMs withdrawn from your stock by {{withdrawn_by}}",
        "# SIM stock withdrawn\n\nHello {{name}}, **{{withdrawn_by}}** has taken back"
        " **{{quantity}}** SIMs that were still available in the stock of {{partner_name}}."
        "\n\n{{details}}\n\nRemarks:\n\n> {{remarks}}\n\nDate: {{date}}. SIMs already given"
        " to customers are not affected. Questions? Write to {{support_email}}.\n\n{{button}}",
        "Open your stock",
        "login_url",
        (*_COMMON, "withdrawn_by", "partner_name", "quantity", "details", "remarks", "date"),
    ),
    TemplateDef(
        "partner_license_key",
        "Partner: license activation key",
        "Sent by the Super Admin from License Management: the partner's one-time activation key"
        " and a link to the activation page. Keep {{activation_key}} or {{button}} in the"
        " message, or the partner can't activate.",
        "Your {{platform_name}} license key for {{partner_name}}",
        "# Activate your account\n\nHello, your license **{{license_number}}** for"
        " **{{partner_name}}** is ready (plan {{plan}}, valid until {{valid_until}}).\n\n"
        "Your activation key:\n\n{{activation_key}}\n\nThe key works **once**. Open the"
        " activation page and paste it there, or just use the button. Until it is used, your"
        " account and the accounts below it can't sign in or sell.\n\nKeep this email private."
        " Questions? Write to {{support_email}}.\n\n{{button}}",
        "Activate now",
        "activate_url",
        (
            "name",
            "email",
            "platform_name",
            "account_name",
            "support_email",
            "partner_name",
            "license_number",
            "plan",
            "valid_until",
            "activation_key",
            "activate_url",
        ),
    ),
    TemplateDef(
        "test",
        "Test message",
        "Sent from the mail settings to check that sending works.",
        "Test email from {{platform_name}}",
        "# It works\n\nHello {{name}}, this is a test email from {{platform_name}}. If you can"
        " read this, email sending is set up correctly.\n\n{{button}}",
        "Open {{platform_name}}",
        "login_url",
        _COMMON,
    ),
    # --- MVNO subscriptions
    TemplateDef(
        "customer_mvno_paid",
        "MVNO: payment received",
        "Sent to an MVNO customer after every payment, by card or from the saved card.",
        "Payment received: {{amount}} for {{plan_name}}",
        "# Payment received\n\nHello {{name}}, thank you. We received **{{amount}}** on"
        " {{paid_on}}.\n\n- Plan: {{plan_name}} ({{term}})\n- Each month: {{allowance}}\n"
        "- Bill: {{bill_number}}\n- Subscription: {{subscription_number}}\n\n{{button}}",
        "View your subscription",
        "account_url",
        (*_MVNO, "bill_number", "paid_on"),
    ),
    TemplateDef(
        "customer_mvno_esim",
        "MVNO: your eSIM and number",
        "Sent to an MVNO customer when their eSIM is issued: their number and the QR code.",
        "Your number is {{phone_number}}",
        "# Welcome, {{name}}\n\nYour number is **{{phone_number}}** and your **{{plan_name}}** plan"
        " is active until {{end_date}}. Scan this QR code with the phone you'll use:\n\n"
        "{{qr_code}}\n\nOn an iPhone you can also tap the button to install it.\n\n{{button}}\n\n"
        "Can't scan? Enter these by hand:\n\n- SM-DP+ address: `{{smdp_address}}`\n"
        "- Activation code: `{{matching_id}}`\n- ICCID: {{iccid}}\n\nEach month you get"
        " {{allowance}}. Your PIN and PUK codes are in your account.",
        "Install on iPhone",
        "install_url",
        (*_MVNO, "qr_code", "activation_code", "smdp_address", "matching_id", "install_url"),
    ),
    TemplateDef(
        "customer_mvno_shipping",
        "MVNO: your SIM card is on its way",
        "Sent to an MVNO customer who chose a physical SIM, once a SIM is set aside for them.",
        "Your SIM card is on its way",
        "# Your SIM card is on its way\n\nHello {{name}}, we're sending the SIM for your"
        " **{{plan_name}}** plan. Your number will be **{{phone_number}}**.\n\nYour paid time"
        " starts when the SIM is switched on, not today.\n\n{{button}}",
        "View your subscription",
        "account_url",
        _MVNO,
    ),
    TemplateDef(
        "customer_mvno_active",
        "MVNO: your SIM card is active",
        "Sent to an MVNO customer when their physical SIM is switched on.",
        "Your number {{phone_number}} is active",
        "# You're connected\n\nHello {{name}}, your number **{{phone_number}}** works now. Your"
        " **{{plan_name}}** plan runs until {{end_date}}.\n\nEach month you get {{allowance}}. Your"
        " PIN and PUK codes are in your account.\n\n{{button}}",
        "View your subscription",
        "account_url",
        _MVNO,
    ),
    TemplateDef(
        "customer_mvno_expiring",
        "MVNO: your plan ends soon",
        "The reminder before an MVNO plan ends, for customers who pay by hand.",
        "Your {{plan_name}} plan ends in {{days_left}}",
        "# Your plan ends in {{days_left}}\n\nHello {{name}}, your **{{plan_name}}** plan on"
        " {{phone_number}} is paid until **{{end_date}}**. Renew it for {{term}} to keep your"
        " number working.\n\n- To pay: **{{amount}}**\n\n{{button}}\n\nWant to stop thinking about"
        " it? Save a card in your account and it renews by itself.",
        "Renew now",
        "account_url",
        (*_MVNO, "days_left"),
    ),
    TemplateDef(
        "customer_mvno_debit_soon",
        "MVNO: we'll charge your card soon",
        "Sent before every automatic payment, with the amount and the date.",
        "We'll charge {{amount}} on {{debit_date}}",
        "# Your plan renews on {{debit_date}}\n\nHello {{name}}, your **{{plan_name}}** plan on"
        " {{phone_number}} renews by itself. There's nothing you need to do.\n\n- Amount:"
        " **{{amount}}**\n- Date: **{{debit_date}}**\n- Card: {{card}}\n\nTo use another card, or"
        " switch automatic payments off, open your account before that date.\n\n{{button}}",
        "Manage your subscription",
        "account_url",
        (*_MVNO, "debit_date"),
    ),
    TemplateDef(
        "customer_mvno_payment_failed",
        "MVNO: payment failed",
        "Sent when a saved card is refused for a renewal.",
        "We couldn't charge {{amount}} for {{plan_name}}",
        "# Your payment didn't go through\n\nHello {{name}}, we tried to charge **{{amount}}** to"
        " your {{card}} for **{{plan_name}}** and it was refused.\n\n- Reason: {{reason}}\n\n"
        "{{next_try}} Your number {{phone_number}} keeps working until **{{stop_date}}**. Pay"
        " now or save another card to keep it.\n\n{{button}}",
        "Pay now",
        "account_url",
        (*_MVNO, "reason", "next_try", "stop_date"),
    ),
    TemplateDef(
        "customer_mvno_overdue",
        "MVNO: renewal not paid",
        "The reminder after an MVNO plan's paid time is over and it isn't renewed.",
        "Your {{plan_name}} plan isn't renewed yet",
        "# Renew to keep your number\n\nHello {{name}}, the paid time of your **{{plan_name}}**"
        " plan is over. Your number {{phone_number}} keeps working until **{{stop_date}}**.\n\n- To"
        " pay: **{{amount}}**\n\n{{button}}",
        "Pay now",
        "account_url",
        (*_MVNO, "stop_date"),
    ),
    TemplateDef(
        "customer_mvno_suspended",
        "MVNO: service paused",
        "Sent when an unpaid MVNO subscription is suspended.",
        "Your number {{phone_number}} is paused",
        "# Your service is paused\n\nHello {{name}}, we didn't receive the payment for your"
        " **{{plan_name}}** plan, so {{phone_number}} doesn't work for now. We're keeping the"
        " number for you.\n\nPay **{{amount}}** and it works again at once, with a full"
        " {{term}} from that day.\n\n{{button}}",
        "Pay and reconnect",
        "account_url",
        _MVNO,
    ),
    TemplateDef(
        "customer_mvno_port",
        "MVNO: number transfer update",
        "Sent at every step of a number moving in or out.",
        "{{transfer}}: {{status}}",
        "# {{transfer}}\n\nHello {{name}}, here is the latest on {{phone_number}}: **{{status}}**."
        "\n\n{{details}}\n\n{{button}}",
        "View your subscription",
        "account_url",
        (*_MVNO, "transfer", "status", "details"),
    ),
)
TEMPLATE_BY_KEY = {t.key: t for t in TEMPLATES}

SAMPLE_VALUES = {
    "license_number": "LIC-7F3A21C9",
    "plan": "Growth",
    "valid_until": "12 Dec 2027",
    "activation_key": "KKL1-gAAAAABn...example...Qx9",
    "activate_url": "https://admin.example.com/activate?key=KKL1-example",
    "agent": "Payments",
    "issue": "42% of payments failed at Acme Mobile in the last 60 min",
    "more": "2 more new issues are waiting in the app.",
    "issues_url": "https://admin.example.com/automation/issues",
    "day": "10 Dec 2026",
    "period": "whole day, Asia/Kolkata",
    "sims": "57",
    "plans_added": "9",
    "takings": "USD 1,284.50",
    "breakdown": "Acme Mobile (own shop): 21 SIM(s)\nBolt Travel: 30 SIM(s), 6 plan(s) added\n"
    "Coast eSIM: 6 SIM(s), 3 plan(s) added\n2 other partner(s): none sold",
    "report_url": "https://admin.example.com/automation?agent=sales",
    "name": "Asha Verma",
    "email": "asha@example.com",
    "temporary_password": "Xk7pQ2m-4Rt9wLz!",
    "invited_by": "admin@example.com",
    "account_name": "Acme Mobile",
    "key_name": "Booking backend",
    "created_by": "ops@acme.example.com",
    "code": "482193",
    "minutes": "10",
    "available": "18.40 USD",
    "balance": "18.40 USD",
    "threshold": "100.00 USD",
    "amount": "500.00 USD",
    "reference": "Bank transfer 2026-1128",
    "partner_name": "Acme Mobile",
    "withdrawn_by": "Telkolab",
    "quantity": "25",
    "details": "- 20 x eSIM, data only, from Global Roam\n- 5 x eSIM, full service, from Asia Net",
    "remarks": "Moving unused stock to the Dubai launch.",
    "date": "10 Dec 2026",
    "shop_name": "Acme Travel eSIM",
    "order_number": "ACME-7K3M9Q",
    "plan_name": "Japan 5 GB",
    "data": "5 GB",
    "validity_days": "30",
    "service": "Data only",
    "total": "12.00 USD",
    "next_step": "Your eSIM is on its way: we'll email the QR code in a few minutes.",
    "order_url": "https://shop.example.com/?order=demo&key=demo",
    "activation_code": "LPA:1$smdp.example.com$K2-4F7H2-1QWERT",
    "smdp_address": "smdp.example.com",
    "matching_id": "K2-4F7H2-1QWERT",
    "iccid": "8944500102198304826",
    "install_url": "https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=LPA:1$smdp.example.com$K2-4F7H2-1QWERT",
    "service_tips": "This plan is data only: use WhatsApp, FaceTime or other apps for calls.",
    "reason": "The document number didn't match the name on the order.",
    "ticket_number": "T-7K3M9Q",
    "ticket_subject": "No signal in Japan",
    "status": "open",
    "message": "Please turn on data roaming for the eSIM and pick the NTT Docomo network by hand"
    " in Settings > Mobile data > Network selection.",
    "ticket_url": "https://shop.example.com/store-api/v1/support/page?t=T-7K3M9Q&k=demo",
    "link_url": "https://shop.example.com/",
    "end_date": "14 Jan 2027",
    "country": "Japan",
    "percent": "80",
    "used": "4 GB",
    "left": "1 GB",
    "offer": "Use code TRAVEL10 at checkout.",
}


SIGN_IN_SAMPLE = {
    "device": "Chrome on Windows",
    "place": "Spain",
    "ip": "203.0.113.24",
    "time": "20 Dec 2026, 09:41 UTC",
    "lock_url": "https://admin.example.com/lock-account?t=demo",
}


MVNO_SAMPLE = {
    "shop_name": "Acme Mobile",
    "subscription_number": "MS-7K3M9QXA",
    "bill_number": "MB-4F7H2QWE",
    "plan_name": "Smart 20 GB",
    "allowance": "20 GB data, unlimited minutes, 200 SMS",
    "term": "1 month",
    "phone_number": "+44 7700 900123",
    "amount": "18.00 USD",
    "paid_on": "10 Dec 2026",
    "end_date": "10 Jan 2027",
    "debit_date": "10 Jan 2027",
    "stop_date": "17 Jan 2027",
    "days_left": "3 days",
    "card": "Visa ending 4242",
    "reason": "Your card has insufficient funds.",
    "next_try": "We'll try again on 11 Jan 2027.",
    "transfer": "Bringing your number",
    "status": "A date is set",
    "details": "Date: 14 Jan 2027.",
    "account_url": "https://shop.example.com/account?subscription=demo",
}


def sample_values(key: str) -> dict[str, str]:
    """Sample details for a preview or test of one message."""
    if key.startswith("customer_mvno_"):
        return {**SAMPLE_VALUES, **MVNO_SAMPLE}
    if key in ("login_code", "data_cleanup_code", "new_device_code"):
        return {**SAMPLE_VALUES, **SIGN_IN_SAMPLE}
    if key in ("new_device_sign_in", "sign_in_alert"):
        return {**SAMPLE_VALUES, **SIGN_IN_SAMPLE}
    if key == "customer_used_up":
        return {**SAMPLE_VALUES, "percent": "100", "used": "5 GB", "left": "0 MB"}
    return dict(SAMPLE_VALUES)


_VAR_RE = re.compile(r"\{\{\s*([a-z_]+)\s*\}\}")
# Internal markers that survive escaping and variable filling.
_BUTTON = "%%KK-BUTTON%%"
_QR = "%%KK-QR%%"
_SUBJECT = "%%KK-SUBJECT%%"
_LOCK = "%%KK-LOCK%%"
_BAR = "%%KK-BAR%%"
# Blocks drawn by the renderer, not text with a value.
_DRAWN = {"button", "qr_code", "code", "usage_bar"}

# A paragraph that is only the one-time code, as written now ({{code}}) or in older wording
# (**`{{code}}`**, `{{code}}`, ## {{code}}): shown large in a box.
_CODE_BLOCK_RE = re.compile(r"^(?:##\s*)?(?:\*\*)?`?\{\{\s*code\s*\}\}`?(?:\*\*)?$")
SERIF = "Georgia,'Times New Roman',Times,serif"
MUTED = "#6B7280"


def has_code_box(body: str) -> bool:
    """True when the message shows a one-time code in a box (the verification look)."""
    return any(_CODE_BLOCK_RE.match(b.strip()) for b in re.split(r"\n\s*\n", body.strip()))


def _muted(background: str) -> str:
    """Readable small-print colour for text sitting directly on the page background."""
    r, g, b = (int(background[i : i + 2], 16) for i in (1, 3, 5))
    return "#64748B" if (0.299 * r + 0.587 * g + 0.114 * b) > 140 else "#CBD5E1"


def unknown_variables(text: str, allowed: tuple[str, ...]) -> list[str]:
    ok = set(allowed) | {"button", "year"}
    return sorted({v for v in _VAR_RE.findall(text) if v not in ok})


def fill_plain(text: str, values: dict[str, str]) -> str:
    return _VAR_RE.sub(lambda m: values.get(m.group(1), ""), text)


def without_empty(body: str, values: dict[str, str]) -> str:
    """The body without the paragraphs that are only one variable with nothing in it (an offer
    when there is none), and without list lines whose value isn't known."""
    kept = []
    for block in re.split(r"\n\s*\n", body.strip()):
        m = re.fullmatch(r"(?:\*\*)?\{\{\s*([a-z_]+)\s*\}\}(?:\*\*)?", block.strip())
        if m and m.group(1) not in _DRAWN and not values.get(m.group(1), "").strip():
            continue
        if "\n" in block:
            lines = [x for x in block.split("\n") if not _bare_item(x, values)]
            if not lines:
                continue
            block = "\n".join(lines)
        kept.append(block)
    return "\n\n".join(kept)


def _bare_item(line: str, values: dict[str, str]) -> bool:
    """A list line like "- Valid until: **{{end_date}}**" whose value isn't known."""
    m = re.fullmatch(r"\s*- [^{}]*:\s*(?:\*\*)?\{\{\s*([a-z_]+)\s*\}\}(?:\*\*)?\s*", line)
    return m is not None and not values.get(m.group(1), "").strip()


def _percent(values: dict[str, str]) -> int:
    try:
        return max(0, min(100, int(float(values.get("percent") or 0))))
    except ValueError:
        return 0


def _bar_html(percent: int, color: str, track: str) -> str:
    """How much is used, as a rounded bar every mail app can draw (table cells)."""
    cell = "height:10px;line-height:10px;font-size:1px"
    full = (
        f'<td width="{percent}%" style="{cell};background:{color};border-radius:999px">&nbsp;</td>'
    )
    rest = f'<td style="{cell}">&nbsp;</td>' if percent < 100 else ""
    return (
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
        f'style="margin:4px 0 22px 0;background:{track};border-radius:999px;'
        f'border-collapse:separate"><tr>{full if percent else ""}{rest}</tr></table>'
    )


@dataclass
class Style:
    font: str
    size: int
    heading_size: int
    line_height: float
    text: str
    heading: str
    link: str
    button: str
    button_text: str
    button_radius: str
    code_bg: str


def _inline(escaped: str, st: Style) -> str:
    """Apply inline formatting to already-escaped text (placeholders still unfilled)."""
    out = re.sub(
        r"`([^`\n]+)`",
        lambda m: (
            f"<code style=\"font-family:'Courier New',monospace;background:{st.code_bg};"
            f'padding:2px 6px;border-radius:4px;font-size:{st.size}px">{m.group(1)}</code>'
        ),
        escaped,
    )
    out = re.sub(r"\*\*([^*\n]+)\*\*", r"<strong>\1</strong>", out)
    return re.sub(
        r"\[([^\]\n]+)\]\((https?://[^\s)\"<>]+|\{\{\s*[a-z_]+\s*\}\})\)",
        lambda m: (
            f'<a href="{m.group(2)}" style="color:{st.link};text-decoration:underline">'
            f"{m.group(1)}</a>"
        ),
        out,
    )


def body_html(text: str, st: Style, button_html: str) -> str:
    """Turn the text format into email-safe HTML blocks (placeholders still unfilled)."""
    blocks: list[str] = []
    placed = False
    p = f"margin:0 0 16px 0;font-size:{st.size}px;line-height:{st.line_height};color:{st.text}"
    code_look = has_code_box(text)
    after_code = False
    if code_look:
        blocks.append(_LOCK)
    for raw in re.split(r"\n\s*\n", text.strip()):
        block = raw.strip()
        if not block:
            continue
        if code_look:
            # The verification look: centred, the text around the code in grey, smaller
            # once past the code.
            size = st.size - 1 if after_code else st.size
            p = (
                f"margin:0 0 {12 if after_code else 16}px 0;font-size:{size}px;"
                f"line-height:{st.line_height};color:{MUTED};text-align:center"
            )
        if code_look and _CODE_BLOCK_RE.match(block):
            blocks.append(_code_box(st))
            after_code = True
            continue
        if block.replace(" ", "") == "{{button}}":
            blocks.append(button_html)
            placed = True
            continue
        if block.replace(" ", "") == "{{qr_code}}":
            blocks.append(_QR)
            continue
        if block.replace(" ", "") == "{{usage_bar}}":
            blocks.append(_BAR)
            continue
        lines = block.split("\n")
        if all(line.lstrip().startswith("- ") for line in lines):
            items = "".join(
                f'<li style="margin:0 0 6px 0">{_inline(html.escape(li.lstrip()[2:]), st)}</li>'
                for li in lines
            )
            blocks.append(f'<ul style="{p};padding-left:22px">{items}</ul>')
            continue
        if lines[0].startswith("# ") and code_look:
            blocks.append(
                f'<h1 style="margin:0 0 12px 0;font-family:{SERIF};font-size:'
                f"{st.heading_size + 4}px;line-height:1.25;color:{st.heading};font-weight:400;"
                f'text-align:center">{_inline(html.escape(lines[0][2:]), st)}</h1>'
            )
            lines = lines[1:]
            if not lines:
                continue
        elif lines[0].startswith("# "):
            blocks.append(
                f'<h1 style="margin:0 0 16px 0;font-size:{st.heading_size}px;line-height:1.3;'
                f'color:{st.heading};font-weight:700">{_inline(html.escape(lines[0][2:]), st)}</h1>'
            )
            lines = lines[1:]
            if not lines:
                continue
        inner = "<br>".join(_inline(html.escape(line), st) for line in lines)
        blocks.append(f'<p style="{p}">{inner}</p>')
    if button_html and not placed:
        blocks.append(button_html)
    return "\n".join(blocks)


def _code_box(st: Style) -> str:
    """The one-time code, large and centred in a softly bordered box."""
    return (
        '<table role="presentation" cellpadding="0" cellspacing="0" align="center" '
        'style="margin:16px auto 32px auto;border-collapse:separate">'
        '<tr><td style="border:1px solid #E5E7EB;border-radius:16px;background:#FFFFFF;'
        f"padding:20px 40px;font-family:{st.font};font-size:44px;line-height:1.1;"
        f'font-weight:500;letter-spacing:2px;color:{st.text};text-align:center">'
        "{{code}}</td></tr></table>"
    )


def _lock_html(src: str) -> str:
    return (
        '<table role="presentation" cellpadding="0" cellspacing="0" align="center" '
        'style="margin:8px auto 28px auto"><tr><td align="center">'
        f'<img src="{html.escape(src, quote=True)}" width="104" height="104" alt="" '
        'style="display:block;border:0;width:104px;height:104px"></td></tr></table>'
    )


def fill_html(markup: str, values: dict[str, str]) -> str:
    # A value on several lines (a report's breakdown) keeps its lines.
    return _VAR_RE.sub(
        lambda m: html.escape(values.get(m.group(1), ""), quote=True).replace("\n", "<br>"),
        markup,
    )


def plain_text(text: str, values: dict[str, str], button: tuple[str, str] | None) -> str:
    out = []
    for raw in re.split(r"\n\s*\n", text.strip()):
        block = raw.strip()
        if block.replace(" ", "") == "{{button}}":
            if button:
                out.append(f"{button[0]}: {button[1]}")
            continue
        if block.replace(" ", "") == "{{qr_code}}":
            if values.get("activation_code"):
                out.append(f"eSIM activation code (for the QR code): {values['activation_code']}")
            continue
        if block.replace(" ", "") == "{{usage_bar}}":
            continue  # the figures are in the text around it
        block = re.sub(r"^#{1,2} ", "", block)
        block = re.sub(r"\*\*([^*\n]+)\*\*", r"\1", block)
        block = re.sub(r"`([^`\n]+)`", r"\1", block)
        block = re.sub(r"\[([^\]\n]+)\]\(([^)\s]+)\)", r"\1 (\2)", block)
        out.append(block)
    if button and "{{button}}" not in text.replace(" ", ""):
        out.append(f"{button[0]}: {button[1]}")
    return fill_plain("\n\n".join(out), values)


@dataclass
class BrandInfo:
    platform_name: str
    primary_color: str
    accent_color: str
    support_email: str | None
    logo_src: str | None  # "cid:logo" when sending, a URL in previews


def render(
    layout: Layout,
    brand: BrandInfo,
    *,
    subject: str,
    body: str,
    button_label: str | None,
    button_url: str | None,
    values: dict[str, str],
    qr_src: str | None = None,
    lock_src: str | None = None,
    unsubscribe: tuple[str, str, str] | None = None,
) -> tuple[str, str, str]:
    """Return (subject, html, text) with every variable filled. qr_src: the eSIM QR code
    picture ("cid:qr" when sending, a data: address in previews) for a {{qr_code}} block.
    lock_src: the lock picture over a message with a code box ("cid:lock" or a data: address).
    unsubscribe: (words, address, postal address) under a marketing message."""
    primary = brand.primary_color
    body = without_empty(body, values)
    st = Style(
        font=FONTS[layout.font_family][1],
        size=layout.font_size,
        heading_size=layout.heading_size,
        line_height=layout.line_height,
        text=layout.text_color,
        heading=layout.heading_color or layout.text_color,
        link=layout.link_color or primary,
        button=layout.button_color or primary,
        button_text=layout.button_text_color,
        button_radius={"square": "0", "rounded": "6px", "pill": "999px"}[layout.button_shape],
        code_bg="#F1F5F9" if layout.content_background.upper() != "#F1F5F9" else "#E2E8F0",
    )
    label = fill_plain(button_label, values) if button_label else None
    button_html = ""
    if label and button_url:
        button_html = (
            '<table role="presentation" cellpadding="0" cellspacing="0" '
            'style="margin:8px 0 20px 0">'
            f'<tr><td style="border-radius:{st.button_radius};background:{st.button}">'
            f'<a href="{html.escape(button_url, quote=True)}" style="display:inline-block;'
            f"padding:12px 24px;font-family:{st.font};font-size:{st.size}px;font-weight:600;"
            f'color:{st.button_text};text-decoration:none;border-radius:{st.button_radius}">'
            f"{html.escape(label)}</a></td></tr></table>"
        )
    content = fill_html(body_html(body, st, _BUTTON if button_html else ""), values)
    content = content.replace(_BUTTON, button_html)
    qr_html = ""
    if qr_src:
        qr_html = (
            '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px'
            ' 0"><tr><td style="background:#FFFFFF;padding:12px;border:1px solid #E2E8F0;'
            f'border-radius:12px"><img src="{html.escape(qr_src, quote=True)}" width="220"'
            ' height="220" alt="eSIM QR code" style="display:block;border:0;width:220px;'
            'height:220px"></td></tr></table>'
        )
    content = content.replace(_QR, qr_html)
    content = content.replace(_LOCK, _lock_html(lock_src) if lock_src else "")
    if _BAR in content:
        content = content.replace(_BAR, _bar_html(_percent(values), st.button, st.code_bg))
    content_pad = "40px 32px 16px 32px" if has_code_box(body) else "32px"

    header_bg = layout.header_background or brand.accent_color
    header_text = fill_plain(layout.header_text, values) if layout.header_text else None
    logo = ""
    if layout.show_logo and brand.logo_src:
        logo = (
            f'<img src="{html.escape(brand.logo_src, quote=True)}" width="{layout.logo_width}" '
            f'alt="{html.escape(brand.platform_name, quote=True)}" style="display:block;'
            f'max-width:100%;height:auto;border:0;{_align_margin(layout.logo_align)}">'
        )
    title = ""
    if header_text or not logo:
        title = (
            f'<div style="font-family:{st.font};font-size:{layout.heading_size - 2}px;'
            f"font-weight:700;color:{layout.header_text_color};"
            f'{"margin-top:10px;" if logo else ""}">'
            f"{html.escape(header_text or brand.platform_name)}</div>"
        )
    footer = "<br>".join(html.escape(line) for line in layout.footer_text.strip().split("\n"))
    below = "<br>".join(html.escape(line) for line in layout.below_footer_text.strip().split("\n"))
    if unsubscribe:
        words, url, postal = unsubscribe
        if postal:
            below += "<br>" + "<br>".join(html.escape(x) for x in postal.split("\n"))
        below += (
            f'<br><a href="{html.escape(url, quote=True)}" '
            f'style="color:{_muted(layout.background)};text-decoration:underline">{html.escape(words)}</a>'
        )
    footer_bg = layout.footer_background or layout.background
    radius = layout.corner_radius
    boxed = footer_bg.lower() != layout.background.lower()  # footer joins the card
    body_corners = f"0 0 {0 if boxed else radius}px {0 if boxed else radius}px"
    footer_corners = f"0 0 {radius}px {radius}px" if boxed else "0"
    footer_pad = "20px 32px" if boxed else "20px 32px 8px 32px"
    page = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light"><title>{_SUBJECT}</title></head>
<body style="margin:0;padding:0;background:{layout.background}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="background:{layout.background};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
 style="max-width:{layout.content_width}px;border-collapse:separate">
<tr><td style="background:{header_bg};padding:24px 32px;border-radius:{radius}px {radius}px 0 0;
 text-align:{layout.logo_align}">{logo}{title}</td></tr>
<tr><td style="background:{layout.content_background};padding:{content_pad};font-family:{st.font};
 color:{st.text};border-radius:{body_corners}">{content}</td></tr>
<tr><td style="background:{footer_bg};padding:{footer_pad};font-family:{st.font};
 border-radius:{footer_corners};font-size:{layout.footer_font_size}px;line-height:1.5;color:{layout.footer_text_color};
 text-align:center">{footer}</td></tr>
<tr><td style="padding:12px 32px 0 32px;font-family:{st.font};
 font-size:{max(layout.footer_font_size - 2, 10)}px;line-height:1.5;
 color:{_muted(layout.background)};text-align:center">{below}</td></tr>
</table></td></tr></table></body></html>"""
    filled_subject = fill_plain(subject, values)
    page = fill_html(page, values).replace(_SUBJECT, html.escape(filled_subject))
    text = plain_text(body, values, (label, button_url) if label and button_url else None)
    text += "\n\n--\n" + fill_plain(layout.footer_text, values)
    if unsubscribe:
        text += f"\n\n{unsubscribe[0]}: {unsubscribe[1]}"
    return filled_subject, page, text


def _align_margin(align: str) -> str:
    return {"left": "margin:0", "center": "margin:0 auto", "right": "margin:0 0 0 auto"}[align]
