"""A hypothetical portfolio for the public demo, the canary and tests. Never a real account.

Every figure here is invented. Statements are written from the same numbers they cite,
so grounding checks can compare them exactly.
"""

from __future__ import annotations

import hashlib
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta

from ..contract.common import AccountScope, Model, ToolName
from ..contract.facts import (
    CountValue,
    DateValue,
    Fact,
    FactPack,
    Lead,
    LocalizedText,
    Missing,
    MoneyValue,
    PercentagePointsValue,
    QuantityValue,
    RatioValue,
)
from ..contract.link import Grant
from ..contract.tools import (
    BriefArgs,
    DraftThesisArgs,
    EventsArgs,
    ExposureArgs,
    HoldingArgs,
    PerformanceArgs,
    PreTradeCheckArgs,
    ThesesArgs,
    ThesisCheckArgs,
    VerifyArgs,
)
from ..runtime import ToolError, effective_disclosure

SNAPSHOT = "run_20261130T2100Z"
AS_OF = datetime(2026, 11, 30, 21, 0, tzinfo=UTC)
TODAY = AS_OF.date()
SOURCE = "Synthetic portfolio, not a real account"
INVESTED_GBP = 205_422.14
EVENT_WINDOW_DAYS = 60
REVIEW_DUE_DAYS = 14

MONTHS_EN = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)  # fmt: skip


@dataclass(frozen=True)
class Holding:
    ticker: str
    name: str
    account: str
    kind: str
    weight: float
    lookthrough: float | None
    today_pp: float
    since_purchase: float
    sector: str
    quantity: float
    average_price_gbp: float


HOLDINGS: tuple[Holding, ...] = (
    Holding("VUAG", "Vanguard S&P 500 UCITS ETF", "isa", "fund", 0.3120, None, -0.35, 0.226, "Fund", 520, 82.40),
    Holding("EQQQ", "Invesco EQQQ Nasdaq-100 UCITS ETF", "invest", "fund", 0.1700, None, -0.30, 0.274, "Fund", 63, 388.10),
    Holding("NVDA", "NVIDIA", "invest", "stock", 0.0874, 0.1302, -0.60, 0.912, "Information Technology", 128, 73.20),
    Holding("IGLT", "iShares Core UK Gilts UCITS ETF", "isa", "fund", 0.0700, None, 0.01, -0.021, "Fund", 1150, 11.90),
    Holding("SGLN", "iShares Physical Gold ETC", "isa", "fund", 0.0623, None, 0.03, 0.181, "Fund", 300, 36.20),
    Holding("AMD", "Advanced Micro Devices", "invest", "stock", 0.0621, 0.0893, -0.40, 0.384, "Information Technology", 96, 95.60),
    Holding("MSFT", "Microsoft", "isa", "stock", 0.0512, 0.0898, -0.08, 0.143, "Information Technology", 28, 327.50),
    Holding("AZN", "AstraZeneca", "isa", "stock", 0.0480, 0.0491, 0.02, 0.097, "Health Care", 82, 109.80),
    Holding("SHEL", "Shell", "invest", "stock", 0.0460, 0.0472, -0.05, 0.064, "Energy", 340, 26.10),
    Holding("ULVR", "Unilever", "isa", "stock", 0.0410, 0.0423, 0.01, 0.052, "Consumer Staples", 180, 44.50),
    Holding("BE", "Bloom Energy", "invest", "stock", 0.0230, 0.0231, -0.09, 0.415, "Industrials", 260, 13.10),
)  # fmt: skip
CASH_WEIGHT = round(1 - sum(holding.weight for holding in HOLDINGS), 10)

EXPOSURE: dict[str, dict[str, float]] = {
    "sector": {
        "Information Technology": 0.3800,
        "Health Care": 0.0890,
        "UK government bonds": 0.0700,
        "Communication Services": 0.0650,
        "Consumer Discretionary": 0.0650,
        "Consumer Staples": 0.0620,
        "Gold": 0.0623,
        "Financials": 0.0610,
        "Energy": 0.0590,
        "Industrials": 0.0540,
        "Cash": CASH_WEIGHT,
    },
    "country": {
        "United States": 0.6450,
        "United Kingdom": 0.2410,
        "Gold": 0.0623,
        "Cash": CASH_WEIGHT,
    },
    "currency": {"USD": 0.7120, "GBP": 0.2610, "EUR": 0.0270},
    "company": {
        "NVIDIA": 0.1302,
        "Microsoft": 0.0898,
        "Advanced Micro Devices": 0.0893,
        "AstraZeneca": 0.0491,
        "Shell": 0.0472,
        "Unilever": 0.0423,
        "Apple": 0.0412,
        "Alphabet": 0.0301,
        "Amazon": 0.0298,
        "Meta Platforms": 0.0233,
        "Bloom Energy": 0.0231,
    },
}
for _name, _weights in EXPOSURE.items():
    _other = round(1 - sum(_weights.values()), 10)
    if _name != "company" and _other > 1e-4:
        _weights["Other"] = _other
LOOKTHROUGH_COVERAGE = 0.962

# (portfolio return, benchmark return, maximum drawdown) per range for all accounts.
PERFORMANCE: dict[str, tuple[float, float, float]] = {
    "1D": (-0.0180, -0.0192, -0.0180),
    "5D": (-0.0310, -0.0285, -0.0365),
    "1M": (0.0120, 0.0098, -0.0480),
    "3M": (0.0540, 0.0475, -0.0610),
    "6M": (0.0870, 0.0790, -0.0720),
    "YTD": (0.1410, 0.1250, -0.1120),
    "1Y": (0.1237, 0.1102, -0.1120),
    "ALL": (0.3120, 0.2890, -0.1580),
}
SCOPE_FACTOR = {"all": 1.0, "invest": 1.18, "isa": 0.86}
BENCHMARKS = {"VOO", "SPY", "VUAG"}


@dataclass(frozen=True)
class Event:
    ticker: str | None
    kind: str
    day: date
    en: str
    zh: str


EVENTS: tuple[Event, ...] = (
    Event("SHEL", "ex_dividend", date(2026, 12, 11), "Shell goes ex-dividend", "Shell 除息"),
    Event(None, "official_release", date(2026, 12, 17), "UK consumer price inflation for November is published by the ONS", "英国国家统计局公布 11 月消费者价格通胀"),
    Event("MSFT", "earnings", date(2027, 1, 26), "Microsoft reports quarterly results", "Microsoft 发布季度业绩"),
    Event("AMD", "earnings", date(2027, 1, 27), "AMD reports quarterly results", "AMD 发布季度业绩"),
    Event("NVDA", "earnings", date(2027, 2, 24), "NVIDIA reports quarterly results", "NVIDIA 发布季度业绩"),
)  # fmt: skip

LEADS: tuple[tuple[str, str, str, datetime], ...] = (
    ("NVDA", "Chipmakers fall as investors reassess data-centre spending", "Synthetic Wire", datetime(2026, 11, 30, 14, 5, tzinfo=UTC)),
    ("AMD", "AMD shows its next accelerator to cloud customers", "Synthetic Wire", datetime(2026, 11, 28, 9, 30, tzinfo=UTC)),
)  # fmt: skip


@dataclass(frozen=True)
class Condition:
    text: str
    kind: str
    threshold: float
    observed: float


@dataclass(frozen=True)
class Thesis:
    ticker: str
    title: str
    status: str
    opened: date
    review: date
    assumptions: tuple[str, ...]
    conditions: tuple[Condition, ...]
    watch: tuple[str, ...] = field(default_factory=tuple)


THESES: dict[str, Thesis] = {
    "AMD": Thesis(
        "AMD",
        "Data-centre accelerators",
        "active",
        date(2026, 3, 14),
        date(2027, 2, 15),
        ("Data-centre revenue grows faster than 30% a year",),
        (
            Condition(
                "Gross margin falls for two consecutive quarters", "consecutive_declines", 2, 1
            ),
            Condition(
                "More than 10% of invested assets including funds", "weight_above", 0.10, 0.0893
            ),
        ),
        ("Next accelerator launch date",),
    ),
    "NVDA": Thesis(
        "NVDA",
        "AI infrastructure leader",
        "active",
        date(2025, 8, 2),
        date(2026, 12, 10),
        ("Hyperscaler capital spending keeps rising in 2027",),
        (
            Condition(
                "More than 15% of invested assets including funds", "weight_above", 0.15, 0.1302
            ),
        ),
    ),
}

# A synthetic habit from the decision review.
PRE_EARNINGS_BUYS = 5
PRE_EARNINGS_GAP_PP = -3.1


def fact_id(*parts: object) -> str:
    digest = hashlib.sha256("|".join(str(part) for part in parts).encode()).hexdigest()
    return f"ev_{digest[:12]}"


def pct(value: float, digits: int = 1) -> str:
    text = f"{abs(value) * 100:.{digits}f}%"
    return f"−{text}" if value < 0 and float(f"{abs(value) * 100:.{digits}f}") != 0 else text


def signed_pct(value: float, digits: int = 1) -> str:
    return pct(value, digits) if value < 0 else f"+{pct(value, digits)}"


def points(value: float) -> str:
    text = f"{abs(value):.1f} pp"
    return f"−{text}" if value < 0 else f"+{text}"


def day_en(day: date) -> str:
    return f"{day.day} {MONTHS_EN[day.month - 1]} {day.year}"


def day_zh(day: date) -> str:
    return f"{day.year} 年 {day.month} 月 {day.day} 日"


def gbp(value: float) -> str:
    return f"£{value:,.2f}"


def ratio(name: str, value: float) -> RatioValue:
    return RatioValue(name=name, unit="ratio", value=value)


def pp(name: str, value: float) -> PercentagePointsValue:
    return PercentagePointsValue(name=name, unit="percentage_points", value=value)


def count(name: str, value: int) -> CountValue:
    return CountValue(name=name, unit="count", value=value)


def on(name: str, value: date) -> DateValue:
    return DateValue(name=name, unit="date", value=value)


def money(name: str, value: float) -> MoneyValue:
    return MoneyValue(name=name, unit="money", value=value, currency="GBP")


def quantity(name: str, value: float) -> QuantityValue:
    return QuantityValue(name=name, unit="quantity", value=value)


SCOPE_EN = {"all": "all investment accounts", "invest": "Invest", "isa": "Stocks ISA"}
SCOPE_ZH = {"all": "全部投资账户", "invest": "Invest 账户", "isa": "Stocks ISA 账户"}
SCOPE_OF_EN = {"all": "invested assets", "invest": "the Invest account", "isa": "the Stocks ISA"}
SCOPE_OF_ZH = {"all": "已投资资产", "invest": "Invest 账户", "isa": "Stocks ISA 账户"}


class SyntheticSource:
    """Answers every tool from the fixed portfolio above."""

    def __init__(
        self,
        *,
        base_url: str = "https://connect.tradingmax.engramai.co/demo",
        draft_limit: int = 20,
    ) -> None:
        self._evidence = f"{base_url.rstrip('/')}/e/"
        self._inbox = f"{base_url.rstrip('/')}/inbox/"
        self._draft_limit = draft_limit
        self._drafts: dict[str, list[str]] = {}
        self._index: dict[str, Fact | Lead] | None = None

    async def answer(self, tool: ToolName, arguments: Model, grant: Grant) -> FactPack:
        handler: Callable[[Model, Grant], FactPack] = getattr(self, f"_{tool}")
        return handler(arguments, grant)

    # Helpers

    def _fact(
        self,
        key: str,
        en: str,
        zh: str,
        *values,
        as_of: datetime | date = AS_OF,
        link: str | None = None,
    ) -> Fact:
        identifier = fact_id(key)
        return Fact(
            id=identifier,
            text=LocalizedText(en=en, zh=zh),
            values=list(values),
            as_of=as_of,
            source=SOURCE,
            link=link or f"{self._evidence}{identifier}",
        )

    def _pack(self, tool: ToolName, facts, missing=(), leads=()) -> FactPack:
        return FactPack(
            tool=tool,
            snapshot=SNAPSHOT,
            as_of=AS_OF,
            disclosure="amounts",
            facts=list(facts),
            missing=list(missing),
            leads=list(leads),
        )

    @staticmethod
    def _holdings(scope: AccountScope) -> tuple[tuple[Holding, ...], float]:
        chosen = tuple(h for h in HOLDINGS if scope == "all" or h.account == scope)
        total = 1.0 if scope == "all" else sum(h.weight for h in chosen)
        return chosen, total

    @staticmethod
    def _find(ticker: str) -> Holding | None:
        wanted = ticker.upper().split(":")[-1]
        return next((h for h in HOLDINGS if h.ticker == wanted), None)

    def _lead(self, ticker: str, headline: str, publisher: str, published: datetime) -> Lead:
        return Lead(
            id=fact_id("lead", ticker, headline),
            headline=headline,
            publisher=publisher,
            published_at=published,
        )

    def _event_fact(self, event: Event) -> Fact:
        when_en, when_zh = day_en(event.day), day_zh(event.day)
        return self._fact(
            f"event|{event.ticker}|{event.kind}|{event.day}",
            f"{event.en} on {when_en}.",
            f"{event.zh}：{when_zh}。",
            on("date", event.day),
            as_of=TODAY,
        )

    def _thesis_flags(self, thesis: Thesis) -> list[str]:
        flags = []
        if any(self._condition_state(c) == "at_risk" for c in thesis.conditions):
            flags.append("at_risk")
        if any(self._condition_state(c) == "broken" for c in thesis.conditions):
            flags.append("condition_met")
        if (thesis.review - TODAY).days <= REVIEW_DUE_DAYS:
            flags.append("review_due")
        return flags

    @staticmethod
    def _condition_state(condition: Condition) -> str:
        if condition.kind == "consecutive_declines":
            if condition.observed >= condition.threshold:
                return "broken"
            return "at_risk" if condition.observed > 0 else "holds"
        return "broken" if condition.observed > condition.threshold else "holds"

    # Tools

    def _brief(self, args: BriefArgs, grant: Grant) -> FactPack:
        holdings, total = self._holdings(args.scope)
        today = sum(h.today_pp for h in holdings) / total
        movers = sorted(holdings, key=lambda h: abs(h.today_pp), reverse=True)[:3]
        since = args.since or TODAY
        missing = []
        if since < TODAY:
            missing.append(
                Missing(subject=f"Changes since {since.isoformat()}", reason="latest_session_only")
            )
        facts = [
            self._fact(
                f"brief|move|{args.scope}",
                f"{SCOPE_EN[args.scope].capitalize()} moved {signed_pct(today / 100)} "
                f"in the latest session, {day_en(TODAY)}.",
                f"{SCOPE_ZH[args.scope]}在最近一个交易日（{day_zh(TODAY)}）变动 {signed_pct(today / 100)}。",
                ratio("return", round(today / 100, 6)),
            ),
            self._fact(
                f"brief|value|{args.scope}",
                f"{SCOPE_EN[args.scope].capitalize()} are worth {gbp(INVESTED_GBP * total)}.",
                f"{SCOPE_ZH[args.scope]}的价值为 {gbp(INVESTED_GBP * total)}。",
                money("value", round(INVESTED_GBP * total, 2)),
            ),
        ]
        for holding in movers:
            contribution = holding.today_pp / total
            facts.append(
                self._fact(
                    f"brief|mover|{args.scope}|{holding.ticker}",
                    f"{holding.ticker} contributed {points(contribution)}.",
                    f"{holding.ticker} 贡献 {points(contribution)}。",
                    pp("contribution", round(contribution, 4)),
                )
            )
        for event in EVENTS:
            if 0 <= (event.day - TODAY).days <= 30 and (
                event.ticker is None or any(h.ticker == event.ticker for h in holdings)
            ):
                facts.append(self._event_fact(event))
        for thesis in THESES.values():
            flags = self._thesis_flags(thesis)
            if flags:
                facts.append(self._thesis_fact(thesis, flags))
        facts.append(
            self._fact(
                "brief|freshness",
                "Holdings and prices are as of 21:00 UTC on 30 November 2026.",
                "持仓和价格截至 2026 年 11 月 30 日 21:00（UTC）。",
                on("as_of", TODAY),
            )
        )
        leads = [self._lead(*lead) for lead in LEADS if lead[3].date() >= since]
        return self._pack("brief", facts, missing, leads)

    def _thesis_fact(self, thesis: Thesis, flags: list[str]) -> Fact:
        labels_en = {
            "at_risk": "a condition is close to being met",
            "condition_met": "a condition has been met",
            "review_due": f"its review is due on {day_en(thesis.review)}",
        }
        labels_zh = {
            "at_risk": "有一项条件接近触发",
            "condition_met": "有一项条件已经触发",
            "review_due": f"复盘日期为 {day_zh(thesis.review)}",
        }
        return self._fact(
            f"thesis|flags|{thesis.ticker}|{','.join(flags)}",
            f"Your {thesis.ticker} thesis needs attention: "
            + "; ".join(labels_en[flag] for flag in flags) + ".",
            f"你的 {thesis.ticker} 投资论点需要关注：" + "；".join(labels_zh[flag] for flag in flags) + "。",
            on("review", thesis.review),
        )  # fmt: skip

    def _holding(self, args: HoldingArgs, grant: Grant) -> FactPack:
        holding = self._find(args.ticker)
        holdings, total = self._holdings(args.scope)
        if holding is None or holding not in holdings:
            raise ToolError("not_held")
        weight = holding.weight / total
        facts = []
        if holding.lookthrough is None:
            facts.append(
                self._fact(
                    f"holding|weight|{args.scope}|{holding.ticker}",
                    f"{holding.ticker} ({holding.name}) is {pct(weight)} of {SCOPE_OF_EN[args.scope]}.",
                    f"{holding.ticker}（{holding.name}）占{SCOPE_OF_ZH[args.scope]}的 {pct(weight)}。",
                    ratio("weight", round(weight, 6)),
                )
            )
        elif args.scope == "all":
            facts.append(
                self._fact(
                    f"holding|weight|{args.scope}|{holding.ticker}",
                    f"{holding.ticker} is {pct(weight)} of invested assets directly and "
                    f"{pct(holding.lookthrough)} including funds.",
                    f"{holding.ticker} 直接持仓占已投资资产的 {pct(weight)}，计入基金穿透后为 "
                    f"{pct(holding.lookthrough)}。",
                    ratio("direct_weight", round(weight, 6)),
                    ratio("lookthrough_weight", holding.lookthrough),
                )
            )
        else:
            facts.append(
                self._fact(
                    f"holding|weight|{args.scope}|{holding.ticker}",
                    f"{holding.ticker} is {pct(weight)} of {SCOPE_OF_EN[args.scope]} directly and "
                    f"{pct(holding.lookthrough)} of all invested assets including funds.",
                    f"{holding.ticker} 直接持仓占{SCOPE_OF_ZH[args.scope]}的 {pct(weight)}，计入基金穿透后占全部"
                    f"已投资资产的 {pct(holding.lookthrough)}。",
                    ratio("direct_weight", round(weight, 6)),
                    ratio("lookthrough_weight", holding.lookthrough),
                )
            )
        facts.append(
            self._fact(
                f"holding|return|{holding.ticker}",
                f"{holding.ticker} is {signed_pct(holding.since_purchase)} since purchase, "
                f"and contributed {points(holding.today_pp / total)} today.",
                f"{holding.ticker} 自买入以来 {signed_pct(holding.since_purchase)}，今日贡献 "
                f"{points(holding.today_pp / total)}。",
                ratio("return_since_purchase", holding.since_purchase),
                pp("contribution_today", round(holding.today_pp / total, 4)),
            )
        )
        facts.append(
            self._fact(
                f"holding|position|{holding.ticker}",
                f"You hold {holding.quantity:g} units of {holding.ticker} at an average price of "
                f"{gbp(holding.average_price_gbp)}.",
                f"你持有 {holding.ticker} {holding.quantity:g} 份，平均成本 "
                f"{gbp(holding.average_price_gbp)}。",
                quantity("units", holding.quantity),
                money("average_price", holding.average_price_gbp),
            )
        )
        for event in EVENTS:
            if (
                event.ticker == holding.ticker
                and 0 <= (event.day - TODAY).days <= EVENT_WINDOW_DAYS
            ):
                facts.append(self._event_fact(event))
        thesis = THESES.get(holding.ticker)
        missing = []
        if thesis is None:
            missing.append(Missing(subject=f"Thesis for {holding.ticker}", reason="no_thesis"))
        elif flags := self._thesis_flags(thesis):
            facts.append(self._thesis_fact(thesis, flags))
        else:
            facts.append(
                self._fact(
                    f"thesis|active|{thesis.ticker}",
                    f"Your {thesis.ticker} thesis is active; its review is on {day_en(thesis.review)}.",
                    f"你的 {thesis.ticker} 投资论点有效；复盘日期为 {day_zh(thesis.review)}。",
                    on("review", thesis.review),
                )
            )
        return self._pack("holding", facts, missing)

    def _exposure(self, args: ExposureArgs, grant: Grant) -> FactPack:
        missing = []
        if args.scope != "all":
            missing.append(Missing(subject="Exposure by account", reason="all_accounts_only"))
        through = args.lookthrough or args.by != "company"
        if not args.lookthrough and through:
            missing.append(Missing(subject="Direct-only exposure", reason="lookthrough_only"))
        rows = EXPOSURE[args.by] if through else {h.name: h.weight for h in HOLDINGS}
        top = sorted(rows.items(), key=lambda item: item[1], reverse=True)[: args.limit]
        facts = [
            self._fact(
                f"exposure|{args.by}|{through}|{name}",
                f"{name}: {pct(weight)} of invested assets"
                + (" including funds." if through else " held directly."),
                f"{name}：占已投资资产的 {pct(weight)}"
                + ("（计入基金穿透）。" if through else "（仅直接持仓）。"),
                ratio("weight", weight),
            )
            for name, weight in top
        ]
        if through:
            facts.append(
                self._fact(
                    "exposure|coverage",
                    f"Fund holdings cover {pct(LOOKTHROUGH_COVERAGE)} of the funds' value.",
                    f"基金持仓数据覆盖基金价值的 {pct(LOOKTHROUGH_COVERAGE)}。",
                    ratio("coverage", LOOKTHROUGH_COVERAGE),
                )
            )
        return self._pack("exposure", facts, missing)

    def _performance(self, args: PerformanceArgs, grant: Grant) -> FactPack:
        portfolio, benchmark, drawdown = PERFORMANCE[args.range]
        factor = SCOPE_FACTOR[args.scope]
        portfolio, drawdown = round(portfolio * factor, 6), round(drawdown * factor, 6)
        chosen = (args.benchmark or "VOO").upper()
        facts = [
            self._fact(
                f"performance|{args.scope}|{args.range}",
                f"Over {args.range}, {SCOPE_EN[args.scope]} returned {signed_pct(portfolio)}, "
                f"with a maximum drawdown of {pct(drawdown)}.",
                f"{args.range} 期间，{SCOPE_ZH[args.scope]}收益 {signed_pct(portfolio)}，最大回撤 "
                f"{pct(drawdown)}。",
                ratio("return", portfolio),
                ratio("max_drawdown", drawdown),
            )
        ]
        missing = []
        if chosen in BENCHMARKS:
            gap = round((portfolio - benchmark) * 100, 2)
            facts.append(
                self._fact(
                    f"performance|benchmark|{args.scope}|{args.range}|{chosen}",
                    f"{chosen} returned {signed_pct(benchmark)} over the same period, a difference "
                    f"of {points(gap)}.",
                    f"同期 {chosen} 收益 {signed_pct(benchmark)}，相差 {points(gap)}。",
                    ratio("benchmark_return", benchmark),
                    pp("difference", gap),
                )
            )
        else:
            missing.append(Missing(subject=f"Benchmark {chosen}", reason="benchmark_unavailable"))
        return self._pack("performance", facts, missing)

    def _events(self, args: EventsArgs, grant: Grant) -> FactPack:
        start = args.start or TODAY
        end = args.end or start + timedelta(days=EVENT_WINDOW_DAYS)
        wanted = args.ticker.upper().split(":")[-1] if args.ticker else None
        held = {h.ticker for h in self._holdings(args.scope)[0]}
        facts = [
            self._event_fact(event)
            for event in EVENTS
            if start <= event.day <= end
            and (event.ticker == wanted if wanted else event.ticker is None or event.ticker in held)
        ]
        leads = []
        if args.headlines:
            leads = [
                self._lead(*lead)
                for lead in LEADS
                if (lead[0] == wanted if wanted else lead[0] in held)
            ]
        return self._pack("events", facts, leads=leads)

    def _pre_trade_check(self, args: PreTradeCheckArgs, grant: Grant) -> FactPack:
        holding = self._find(args.ticker)
        if args.side == "sell" and holding is None:
            raise ToolError("not_held")
        if holding is None:
            raise ToolError("unknown_listing", "the synthetic portfolio covers its holdings only")
        weight = holding.weight
        through = holding.lookthrough if holding.lookthrough is not None else weight
        facts = [
            self._fact(
                f"pretrade|now|{holding.ticker}",
                f"{holding.ticker} is {pct(weight)} of invested assets directly"
                + (f" and {pct(through)} including funds." if holding.lookthrough else "."),
                f"{holding.ticker} 直接持仓占已投资资产的 {pct(weight)}"
                + (f"，计入基金穿透后为 {pct(through)}。" if holding.lookthrough else "。"),
                ratio("direct_weight", weight),
                ratio("lookthrough_weight", through),
            )
        ]
        missing = []
        change = args.weight_change
        if change is None:
            missing.append(Missing(subject="Size of the trade", reason="size_not_given"))
        elif args.side == "buy":
            after, after_through = (
                (weight + change) / (1 + change),
                (through + change) / (1 + change),
            )
            sector = EXPOSURE["sector"].get(holding.sector)
            facts.append(
                self._fact(
                    f"pretrade|after|buy|{holding.ticker}|{change}",
                    f"Buying {pct(change)} of invested assets with new money would make "
                    f"{holding.ticker} {pct(after)} directly and {pct(after_through)} including funds.",
                    f"如果用新资金买入相当于已投资资产 {pct(change)} 的 {holding.ticker}，其直接占比将变为 "
                    f"{pct(after)}，计入基金穿透后为 {pct(after_through)}。",
                    ratio("direct_weight_after", round(after, 6)),
                    ratio("lookthrough_weight_after", round(after_through, 6)),
                )
            )
            if sector is not None:
                sector_after = (sector + change) / (1 + change)
                facts.append(
                    self._fact(
                        f"pretrade|sector|{holding.ticker}|{change}",
                        f"{holding.sector} would go from {pct(sector)} to {pct(sector_after)} "
                        "including funds.",
                        f"{holding.sector} 占比将从 {pct(sector)} 变为 {pct(sector_after)}（计入基金穿透）。",
                        ratio("sector_weight", sector),
                        ratio("sector_weight_after", round(sector_after, 6)),
                    )
                )
            facts.append(
                self._fact(
                    f"pretrade|amount|{holding.ticker}|{change}",
                    f"That purchase is about {gbp(INVESTED_GBP * change)}.",
                    f"这笔买入约为 {gbp(INVESTED_GBP * change)}。",
                    money("trade_value", round(INVESTED_GBP * change, 2)),
                )
            )
        else:
            if change > weight:
                raise ToolError("invalid_arguments", "weight_change is larger than the position")
            facts.append(
                self._fact(
                    f"pretrade|after|sell|{holding.ticker}|{change}",
                    f"Selling {pct(change)} of invested assets and keeping the proceeds as cash "
                    f"would leave {holding.ticker} at {pct(weight - change)} directly.",
                    f"如果卖出相当于已投资资产 {pct(change)} 的 {holding.ticker} 并保留为现金，其直接占比将变为 "
                    f"{pct(weight - change)}。",
                    ratio("direct_weight_after", round(weight - change, 6)),
                )
            )
        upcoming = [
            event
            for event in EVENTS
            if event.ticker == holding.ticker and 0 <= (event.day - TODAY).days <= EVENT_WINDOW_DAYS
        ]
        for event in upcoming:
            facts.append(self._event_fact(event))
        if upcoming and args.side == "buy":
            facts.append(
                self._fact(
                    "pretrade|habit|pre_earnings",
                    f"Your last {PRE_EARNINGS_BUYS} purchases in the week before earnings trailed "
                    f"the S&P 500 by {abs(PRE_EARNINGS_GAP_PP):.1f} percentage points on average "
                    "over the next 20 sessions.",
                    f"你最近 {PRE_EARNINGS_BUYS} 次在财报前一周买入，此后 20 个交易日平均跑输标普 500 "
                    f"{abs(PRE_EARNINGS_GAP_PP):.1f} 个百分点。",
                    count("purchases", PRE_EARNINGS_BUYS),
                    pp("average_gap", PRE_EARNINGS_GAP_PP),
                )
            )
        thesis = THESES.get(holding.ticker)
        if thesis is None:
            missing.append(Missing(subject=f"Thesis for {holding.ticker}", reason="no_thesis"))
        else:
            flags = self._thesis_flags(thesis)
            if flags:
                facts.append(self._thesis_fact(thesis, flags))
        return self._pack("pre_trade_check", facts, missing)

    def _theses(self, args: ThesesArgs, grant: Grant) -> FactPack:
        wanted = args.ticker.upper().split(":")[-1] if args.ticker else None
        chosen = [
            thesis
            for thesis in THESES.values()
            if (wanted is None or thesis.ticker == wanted)
            and (args.status == "all" or thesis.status == args.status)
        ]
        facts = [
            self._fact(
                f"theses|{thesis.ticker}",
                f"{thesis.ticker}: {thesis.title}. Opened {day_en(thesis.opened)}; review on "
                f"{day_en(thesis.review)}. Status: {thesis.status}.",
                f"{thesis.ticker}：{thesis.title}。建立于 {day_zh(thesis.opened)}；复盘日期 "
                f"{day_zh(thesis.review)}。状态：{thesis.status}。",
                on("opened", thesis.opened),
                on("review", thesis.review),
                count("conditions", len(thesis.conditions)),
                as_of=TODAY,
            )
            for thesis in chosen
        ]
        missing = [] if chosen else [Missing(subject="Theses", reason="no_thesis")]
        return self._pack("theses", facts, missing)

    def _thesis_check(self, args: ThesisCheckArgs, grant: Grant) -> FactPack:
        ticker = args.ticker.upper().split(":")[-1]
        thesis = THESES.get(ticker)
        if thesis is None:
            return self._pack(
                "thesis_check", [], [Missing(subject=f"Thesis for {ticker}", reason="no_thesis")]
            )
        facts, missing = [], []
        states_zh = {"holds": "未触发", "at_risk": "接近触发", "broken": "已触发"}
        for condition in thesis.conditions:
            state = self._condition_state(condition)
            if condition.kind == "consecutive_declines":
                en = (
                    f"“{condition.text}”: {int(condition.observed)} of "
                    f"{int(condition.threshold)} consecutive declines so far ({state.replace('_', ' ')})."
                )
                zh = (
                    f"“{condition.text}”：目前已连续下降 {int(condition.observed)} 次，条件为 "
                    f"{int(condition.threshold)} 次（{states_zh[state]}）。"
                )
                values = [
                    count("observed", int(condition.observed)),
                    count("threshold", int(condition.threshold)),
                ]
            else:
                en = (
                    f"“{condition.text}”: {pct(condition.observed)} now against {pct(condition.threshold)} "
                    f"({state.replace('_', ' ')})."
                )
                zh = f"“{condition.text}”：目前为 {pct(condition.observed)}，条件为 {pct(condition.threshold)}（{states_zh[state]}）。"
                values = [
                    ratio("observed", condition.observed),
                    ratio("threshold", condition.threshold),
                ]
            facts.append(self._fact(f"check|{ticker}|{condition.text}", en, zh, *values))
        for assumption in thesis.assumptions:
            missing.append(Missing(subject=f"Assumption: {assumption}", reason="needs_judgement"))
        return self._pack("thesis_check", facts, missing)  # fmt: skip

    def _draft_thesis(self, args: DraftThesisArgs, grant: Grant) -> FactPack:
        drafts = self._drafts.setdefault(grant.agent, [])
        if len(drafts) >= self._draft_limit:
            raise ToolError("draft_limit_reached")
        draft = (
            "drf_"
            + hashlib.sha256(
                f"{grant.agent}|{args.ticker}|{args.title}|{args.thesis}|{len(drafts)}".encode()
            ).hexdigest()[:10]
        )
        drafts.append(draft)
        fact = self._fact(
            f"draft|{draft}",
            f"Draft {draft} for {args.ticker.upper()} is waiting for your approval on Max Connect.",
            f"{args.ticker.upper()} 的草稿 {draft} 正在 Max Connect 等待你的批准。",
            count("waiting", len(drafts)),
            link=f"{self._inbox}{draft}",
        )
        return self._pack("draft_thesis", [fact])

    def _verify(self, args: VerifyArgs, grant: Grant) -> FactPack:
        found = self._evidence_index().get(args.id)
        if found is None:
            raise ToolError("evidence_not_found")
        if isinstance(found, Fact) and found.private and effective_disclosure(grant) == "ratios":
            raise ToolError("scope_denied", "this fact contains amounts")
        if isinstance(found, Lead):
            return self._pack("verify", [], leads=[found])
        return self._pack("verify", [found])

    def _evidence_index(self) -> dict[str, Fact | Lead]:
        if self._index is None:
            grant = Grant(
                agent="index",
                agent_name="index",
                scopes=["portfolio.read", "memory.read"],
                disclosure="amounts",
            )
            packs = [
                self._brief(BriefArgs(), grant),
                self._events(EventsArgs(), grant),
                self._theses(ThesesArgs(status="all"), grant),
            ]
            for scope in ("all", "invest", "isa"):
                packs.extend(
                    self._performance(PerformanceArgs(range=r, scope=scope), grant)
                    for r in PERFORMANCE
                )
            for holding in HOLDINGS:
                packs.append(self._holding(HoldingArgs(ticker=holding.ticker), grant))
                packs.append(
                    self._pre_trade_check(
                        PreTradeCheckArgs(ticker=holding.ticker, side="buy", weight_change=0.01),
                        grant,
                    )
                )
            for by in ("company", "sector", "country", "currency"):
                packs.append(self._exposure(ExposureArgs(by=by, limit=50), grant))
            for ticker in THESES:
                packs.append(self._thesis_check(ThesisCheckArgs(ticker=ticker), grant))
            index: dict[str, Fact | Lead] = {}
            for pack in packs:
                index.update({fact.id: fact for fact in pack.facts})
                index.update({lead.id: lead for lead in pack.leads})
            self._index = index
        return self._index  # fmt: skip
