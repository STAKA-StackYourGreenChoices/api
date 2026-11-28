import { GenericContainer, StartedTestContainer, Wait } from 'testcontainers';

let container: StartedTestContainer | undefined;
export async function startTestRedis() {
  container = await new GenericContainer('redis:7-alpine')
    .withExposedPorts(6379)
    .withWaitStrategy(Wait.forLogMessage('Ready to accept connections'))
    .start();
  process.env.REDIS_URL = `redis://${container.getHost()}:${container.getMappedPort(6379)}/0`;
  return container;
}
export async function stopTestRedis() {
  await container?.stop();
  container = undefined;
}
