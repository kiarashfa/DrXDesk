<script>
  import TopBar from './components/TopBar.svelte';
  import SignIn from './components/SignIn.svelte';
  import Toast from './components/Toast.svelte';
  import Home from './views/Home.svelte';
  import NewFilm from './views/NewFilm.svelte';
  import Drafts from './views/Drafts.svelte';
  import Release from './views/Release.svelte';
  import { getHealth } from './lib/api.js';

  // Routes live in the hash: #/, #/new, #/new?draft=<id>, #/drafts, #/release.
  const ROUTES = ['new', 'drafts', 'release'];
  function parse(hash) {
    const [path, query = ''] = hash.replace(/^#\/?/, '').split('?');
    return { route: ROUTES.includes(path) ? path : 'home', params: new URLSearchParams(query) };
  }

  let loc = $state(parse(location.hash));
  let health = $state(null);
  let healthError = $state('');
  let signedOut = $state(false);
  let visit = $state(0); // remounts a view when its link is followed again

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
      loc = parse(location.hash);
      visit += 1;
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
  <TopBar route={loc.route} {health} {healthError} onrefresh={refresh} />
  <main>
    {#key `${loc.route}:${loc.route === 'new' ? (loc.params.get('draft') ?? '') : visit}`}
      {#if loc.route === 'new'}
        <NewFilm params={loc.params} />
      {:else if loc.route === 'drafts'}
        <Drafts />
      {:else if loc.route === 'release'}
        <Release />
      {:else}
        <Home />
      {/if}
    {/key}
  </main>
  <Toast />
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
