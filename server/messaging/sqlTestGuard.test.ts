import { describe, expect, it } from "vitest";
import { messagingSqlTestConfig } from "./sqlTestGuard";
const valid = {
  MESSAGING_SQL_TEST_OPT_IN: "1",
  MESSAGING_SQL_TEST_URL:
    "mysql://fixture:fixture@127.0.0.1:33306/ologywood_messaging_test_fixture",
};
describe("isolated SQL execution guard", () => {
  it("permits only an opted-in dedicated local disposable schema", () => {
    expect(messagingSqlTestConfig(valid)).toMatchObject({
      host: "127.0.0.1",
      database: "ologywood_messaging_test_fixture",
      user: "fixture",
      port: 33306,
    });
  });
  it.each([
    { ...valid, MESSAGING_SQL_TEST_OPT_IN: undefined },
    { ...valid, DATABASE_URL: "mysql://managed.invalid/application" },
    {
      ...valid,
      MESSAGING_SQL_TEST_URL:
        "mysql://fixture:fixture@managed.invalid/ologywood_messaging_test_fixture",
    },
    {
      ...valid,
      MESSAGING_SQL_TEST_URL: "mysql://fixture:fixture@127.0.0.1/production",
    },
    {
      ...valid,
      MESSAGING_SQL_TEST_URL:
        "mysql://root:fixture@127.0.0.1/ologywood_messaging_test_fixture",
    },
    {
      ...valid,
      MESSAGING_SQL_TEST_URL:
        valid.MESSAGING_SQL_TEST_URL + "?socketPath=/tmp/other.sock",
    },
  ])("rejects unsafe configuration %#", env =>
    expect(() => messagingSqlTestConfig(env)).toThrow()
  );
});
