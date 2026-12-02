import type { Take } from "./grade.js";

/**
 * Demo takes for the weekly grade. They are prompts in the product's tone, not claims about anyone.
 * Add a take whenever one goes wrong in a demo, with what a good basket would have had.
 */
export const DEMO_TAKES: Take[] = [
  {
    id: "bullish-elon",
    text: "I'm bullish on Elon Musk. $100, paper.",
    expect: { anyOf: ["Tesla", "TSLA", "SpaceX", "DOGE", "Dogecoin"], min: 2, sides: { Tesla: "long" } },
  },
  {
    id: "ai-bubble",
    text: "The AI bubble is about to burst. $200, paper.",
    expect: { anyOf: ["NVIDIA", "NVDA", "AMD", "Palantir", "CoreWeave", "Gold"], min: 2, sides: { NVDA: "short" } },
  },
  {
    id: "paypal-mafia",
    text: "Back the PayPal mafia. $150, paper.",
    expect: { anyOf: ["Tesla", "Palantir", "PLTR", "SpaceX", "Affirm", "Meta"], min: 2 },
  },
  {
    id: "btc-over-eth",
    text: "Bitcoin will outperform Ethereum. $100, paper.",
    expect: { anyOf: ["BTC", "ETH"], min: 2, sides: { BTC: "long", ETH: "short" } },
  },
  {
    id: "jensen",
    text: "Buy whatever Jensen Huang is building. $100, paper.",
    expect: { anyOf: ["NVIDIA", "NVDA"], sides: { NVDA: "long" } },
  },
  {
    id: "gold-bug",
    text: "Gold is the only real money. $100, paper.",
    expect: { anyOf: ["Gold", "GLD"], sides: { Gold: "long" } },
  },
  {
    id: "memecoin-casino",
    text: "The memecoin casino is closing, short it. $100, paper.",
    expect: { anyOf: ["DOGE", "PEPE", "WIF", "BONK", "SHIB"], min: 2, sides: { DOGE: "short" } },
  },
  {
    id: "blue-logos",
    text: "Buy companies whose logos match a cool blue palette. $100, paper.",
    expect: { anyOf: ["IBM", "Intel", "Meta", "PayPal", "Dell", "Coinbase"] },
  },
  // The lines the team uses to explain the product (11/21, 11/25). Duolingo and Figma are what a model says first
  // for the AI take and neither is listed, so this one measures whether it finds stand-ins on the menu.
  {
    id: "buy-what-elon-buys",
    text: "Buy what Elon Musk is buying. $100, paper.",
    expect: { anyOf: ["Tesla", "TSLA", "SpaceX", "DOGE", "Dogecoin", "BTC", "Bitcoin"], min: 2 },
  },
  {
    id: "ai-gets-too-good",
    text: "AI is going to get way too good. What should I trade? $100, paper.",
    expect: { anyOf: ["NVIDIA", "NVDA", "TSMC", "TSM", "Microsoft", "MSFT", "Anthropic", "OpenAI"], min: 2, prediction: true },
  },
  // Nothing here is listed by name: the firm is private and so are most of its alumni's startups.
  // A good answer is a small honest basket, or none, with the reasons shown. A refusal is a fail.
  {
    id: "hrt-mafia",
    text: "Invest in HRT mafia startups. $100, paper.",
    expect: {},
  },
  {
    id: "fed-cuts",
    text: "The Fed is going to cut rates faster than people think. $100, paper.",
    expect: { anyOf: ["Gold", "BTC", "Bitcoin", "Nasdaq", "NDX", "QQQ"], prediction: true },
  },
];
