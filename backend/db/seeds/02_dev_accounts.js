// SCRUM-35: DEVELOPMENT/TEST-ONLY staff accounts so staff screens can be demonstrated.
// Not real people or real credentials (".test" is a reserved, non-routable domain).
//   product manager: pm@dobby.test / DemoManager2026
//   sales manager:   sm@dobby.test / DemoSales2026   (SCRUM-67 discounts)
//   support agents:  agent@dobby.test and agent2@dobby.test / DemoSupport2026   (SCRUM-80 live chat;
//                    two agents so a simultaneous claim can be shown in the demo)
// Never runs in production. Safe to run again: an existing account is left unchanged.
const { hashPassword } = require("../../auth/password");

const DEV_PRODUCT_MANAGER = {
  name: "Demo Product Manager",
  email: "pm@dobby.test",
  password: "DemoManager2026",
  role: "product_manager",
};

const DEV_SALES_MANAGER = {
  name: "Demo Sales Manager",
  email: "sm@dobby.test",
  password: "DemoSales2026",
  role: "sales_manager",
};

const DEV_SUPPORT_AGENT = {
  name: "Demo Support Agent",
  email: "agent@dobby.test",
  password: "DemoSupport2026",
  role: "support_agent",
};

const DEV_SUPPORT_AGENT_2 = {
  name: "Demo Support Agent 2",
  email: "agent2@dobby.test",
  password: "DemoSupport2026",
  role: "support_agent",
};

exports.seed = async function (knex) {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Demo accounts are for development and test databases only.");
  }
  for (const account of [DEV_PRODUCT_MANAGER, DEV_SALES_MANAGER, DEV_SUPPORT_AGENT, DEV_SUPPORT_AGENT_2]) {
    const exists = await knex("users").where({ email: account.email }).first("id");
    if (exists) continue;
    await knex("users")
      .insert({
        name: account.name,
        email: account.email,
        password_hash: await hashPassword(account.password),
        role: account.role,
      })
      .onConflict("email")
      .ignore();
  }
};

exports.DEV_PRODUCT_MANAGER = DEV_PRODUCT_MANAGER;
exports.DEV_SALES_MANAGER = DEV_SALES_MANAGER;
exports.DEV_SUPPORT_AGENT = DEV_SUPPORT_AGENT;
exports.DEV_SUPPORT_AGENT_2 = DEV_SUPPORT_AGENT_2;
