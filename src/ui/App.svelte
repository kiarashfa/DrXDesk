<script>
  import TopBar from './components/TopBar.svelte';
  import SignIn from './components/SignIn.svelte';
  import Home from './views/Home.svelte';
  import NewFilm from './views/NewFilm.svelte';
  import Drafts from './views/Drafts.svelte';
  import Release from './views/Release.svelte';
  import { getHealth } from './lib/api.js';

  const ROUTES = ['new', 'drafts', 'release'];
  const parse = (hash) => {
    const r = hash.replace(/^#\/?/, '');
    return ROUTES.includes(r) ? r : 'home';
  };

  let route = $state(parse(location.hash));
  let health = $state(null);
  let healthError = $state('');
  let signedOut = $state(false);

  async function refresh() {
    try {
      health = await getHealth();
      healthError = '';
      signedOut = false;
    } catch (e) {
      if (e.status === 401) signedOut = true;
      else healthError = e.status ? e.message : 'DrXDesk is not answering. Is it still running?';
    }
  }

  $effect(() => {
    const onHash = () => {
      route = parse(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    refresh();
    const timer = setInterval(refresh, 30_000);
    return () => {
      window.removeEventListener('hashchange', onHash);
      clearInterval(timer);
    };
  });
</script>

{#if signedOut}
  <SignIn />
{:else}
  <TopBar {route} {health} {healthError} />
  <main>
    {#if route === 'new'}
      <NewFilm />
    {:else if route === 'drafts'}
      <Drafts />
    {:else if route === 'release'}
      <Release />
    {:else}
      <Home />
    {/if}
  </main>
{/if}

<style>
  main {
    max-width: 1180px;
    margin: 0 auto;
    padding: 1.6rem 1.6rem 4rem;
  }
  @media (max-width: 760px) {
    main {
      padding: 1rem;
    }
  }
</style>
