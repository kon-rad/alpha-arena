import {
  namedProvider,
  fundingStatus,
} from '../providers/arena/providerFunding.js';
import {
  morpheusPostgresCheckout,
  reconcilePostgresCompute,
  researchPostgresAdvisor,
  venicePostgresTopUp,
} from './computePostgres.js';

const [command, name, id, amount, recoverId] = process.argv.slice(2);
try {
  const provider = namedProvider(name, process.env);
  if (command === 'status' && provider)
    console.log(JSON.stringify(await fundingStatus(provider), null, 2));
  else if (command === 'reconcile' && name)
    console.log(JSON.stringify(await reconcilePostgresCompute(name), null, 2));
  else if (command === 'research' && name)
    console.log(JSON.stringify(await researchPostgresAdvisor(name), null, 2));
  else if (command === 'top-up' && name === 'morpheus' && id)
    console.log(
      JSON.stringify(
        await morpheusPostgresCheckout({
          id,
          amount,
          recoverId,
          provider,
          env: process.env,
        }),
        null,
        2,
      ),
    );
  else if (command === 'top-up' && name === 'venice' && id)
    console.log(
      JSON.stringify(
        await venicePostgresTopUp({ id, provider, env: process.env }),
        null,
        2,
      ),
    );
  else
    throw Error(
      'Usage: compute.js status openrouter|morpheus|venice | top-up venice <stable-request-id> | top-up morpheus <stable-id> <amount-micros> [existing-checkout-id] | reconcile <call-id> | research <persona-id>',
    );
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
