<script lang="ts">
    import * as Accordion from "$lib/components/ui/accordion";
    import { Codeblock } from "$lib/components/ui/codeblock";
</script>

<svelte:head>
    <title>Frequently Asked Questions | eepy.page</title>
    <meta
        name="description"
        content="Find answers to common questions about eepy.page subdomains, DNS records, account info, and more." />
    <link rel="canonical" href="https://www.eepy.page/faq" />
    <meta property="og:title" content="Frequently Asked Questions | eepy.page" />
    <meta
        property="og:description"
        content="Find answers to common questions about eepy.page subdomains, DNS records, account info, and more." />
    <meta property="og:url" content="https://www.eepy.page/faq" />
    <meta property="og:type" content="website" />
    <meta name="twitter:title" content="Frequently Asked Questions | eepy.page" />
    <meta
        name="twitter:description"
        content="Find answers to common questions about eepy.page subdomains, DNS records, account info, and more." />
    <meta name="twitter:url" content="https://www.eepy.page/faq" />
</svelte:head>

<div class="bg-card max-w-8xl sentry-unmask mt-8 mr-auto ml-auto w-11/12 rounded-2xl p-6 sm:p-8 border border-border/60">
    <div class="flex w-full flex-col gap-8 p-[clamp(1.25rem,4vw,3.5rem)] max-sm:p-2">
        <h1 class="text-3xl text-center sm:text-4xl font-bold tracking-tight">Frequently Asked Questions</h1>

        <Accordion.Root type="multiple" class="w-full space-y-3">
            <Accordion.Item value="https" class="rounded-xl border border-border bg-background/40 px-6 py-2">
                <Accordion.Trigger class="text-lg font-semibold text-foreground hover:no-underline text-left">
                    Why does my eepy.page domain use HTTPS?
                </Accordion.Trigger>
                <Accordion.Content class="text-muted-foreground text-base leading-7 space-y-4 pt-2">
                    <p>
                        Unfortunately, Google started forcing HTTPS for all <code>.page</code> domains, including eepy.page.
                        We know this is not ideal, but this is a registry-level requirement, so there's nothing we can do about it.
                        However, if you would like to expose a local HTTP-only service to the internet with eepy.page, it's still possible.
                        We recommend using Caddy, a super simple reverse proxy that automatically handles HTTPS for you.
                    </p>

                    <Accordion.Root type="multiple" size="sm" class="mt-4 w-full">
                        <Accordion.Item value="caddy" class="rounded-lg border border-border/70 bg-background/60 px-4 py-1">
                            <Accordion.Trigger class="text-sm font-medium text-foreground hover:no-underline text-left">
                                How do I set up Caddy?
                            </Accordion.Trigger>
                            <Accordion.Content class="text-muted-foreground text-sm leading-6 space-y-3 pt-1">
                                <p>
                                    Install Caddy using the instructions for your operating system at
                                    <a href="https://caddyserver.com/docs/install" target="_blank" rel="noreferrer" class="text-primary underline">caddyserver.com</a>.
                                    Then create a <code>Caddyfile</code> &lpar;no extension&rpar; with your eepy.page hostname and the local port where your app runs:
                                </p>
                                <Codeblock class="w-full" text={'your-subdomain.eepy.page {\n    reverse_proxy localhost:3000\n}'} scrollbar="none" />
                                <p>
                                    Replace <code>your-subdomain.eepy.page</code> with your hostname and <code>3000</code> with your app's local port. Start Caddy from the directory containing the file:
                                </p>
                                <Codeblock class="w-full" text="caddy run" />
                                <p class="text-xs text-muted-foreground">
                                    Caddy can obtain and renew certificates automatically when the hostname points to the machine running Caddy and ports 80 and 443 are reachable.
                                </p>
                            </Accordion.Content>
                        </Accordion.Item>
                    </Accordion.Root>
                </Accordion.Content>
            </Accordion.Item>

            <Accordion.Item value="help" class="rounded-xl border border-border bg-background/40 px-6 py-2">
                <Accordion.Trigger class="text-lg font-semibold text-foreground hover:no-underline text-left">
                    Where can I get help?
                </Accordion.Trigger>
                <Accordion.Content class="text-muted-foreground text-base leading-7 pt-2">
                    <p>
                        If you have any questions not answered by the FAQs above, visit our <a href="/support">Support Center</a> for assistance.
                    </p>
                </Accordion.Content>
            </Accordion.Item>
        </Accordion.Root>
    </div>
</div>
