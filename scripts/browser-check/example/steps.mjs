// An example of a check's steps (README.md): a tap that goes to a screen and back, a tap that
// sends a command to the hub stand-in, and the light's own tap. Run with example/dashboard.json
// and example/hub.json.
export default async function ({ page, find, check }) {
  const seen = { start: await check.screen() };

  await page.click(find.tile('To garden'), { wait: 500 });
  seen.afterToGarden = await check.screen();
  await check.shot('example-garden');
  await page.click(find.tile('Back'), { wait: 500 });
  seen.afterBack = await check.screen();

  const before = check.hubLog().length;
  await page.click(find.tile('Push'), { wait: 500 });
  await page.click(find.tile('Hall'), { wait: 500 });
  seen.hubRequests = check.hubLog().slice(before).map((line) => line.split(' ').slice(1).join(' ')).filter((line) => !line.endsWith('/devices/all'));

  seen.errors = check.errors();

  return seen;
}
