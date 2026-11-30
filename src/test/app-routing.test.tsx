import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { App, categoryRedirect, galleryRedirect, resolvePage } from "@/app";
import { BloomShell } from "@/components/bloom-shell";
import { Contact } from "@/components/bloom-content";
import { Gallery } from "@/components/bloom-gallery";
import type { StoreData } from "@/lib/bloom-api";
import { studioCollection, withStudioCollection } from "@/lib/bloom-collection";
import { bouquetBuilderEnabled, matchesProductCategory, matchesProductColours } from "@/lib/bloom";
import { collectionPages, indexablePaths, matchesCollection } from "@/lib/bloom-seo";

const catalogue: StoreData = {
  products: studioCollection,
  categories: [],
  settings: {},
  reviews: [],
  reels: [],
  cloud: false,
};

describe("App routing", () => {
  it("emails the prefilled gift enquiry through Web3Forms and keeps inputs on failure", async () => {
    const events: unknown[] = [];
    vi.stubGlobal("dataLayer", events);
    const submit = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ success: false }, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    try {
      render(
        <MemoryRouter initialEntries={["/contact?gift=pocketful-of-sun"]}>
          <BloomShell store={catalogue} refreshStore={async () => {}}>
            <Contact />
          </BloomShell>
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: "Test Customer" } });
      fireEvent.change(screen.getByLabelText(/email/i), { target: { value: "test@example.com" } });
      fireEvent.change(screen.getByLabelText(/phone/i), { target: { value: "9876543210" } });
      fireEvent.change(screen.getByLabelText(/needed by/i), { target: { value: "2026-12-01" } });
      const button = screen.getByRole("button", { name: "Send enquiry" });
      const address = screen.getByLabelText(/delivery address/i);
      expect(address).toBeRequired();
      fireEvent.click(button);
      expect(submit).not.toHaveBeenCalled();

      const deliveryAddress = "Flat 2, 18 Main Road\nUruli Kanchan, Pune, Maharashtra 412202";
      fireEvent.change(address, { target: { value: deliveryAddress } });
      fireEvent.click(button);
      expect(await screen.findByRole("alert")).toHaveTextContent("Please try again");
      expect(screen.getByLabelText(/full name/i)).toHaveValue("Test Customer");
      expect(events).toEqual([]);

      fireEvent.click(button);
      expect(await screen.findByRole("status")).toHaveTextContent("Your enquiry has been sent");
      expect(screen.getByLabelText(/full name/i)).toHaveValue("");
      expect(events).toEqual([
        expect.objectContaining({ event: "generate_lead", lead_type: "contact_form" }),
      ]);
      expect(JSON.stringify(events)).not.toMatch(/Test Customer|test@example.com|Flat 2/);
      const [url, request] = submit.mock.calls[1]!;
      expect(url).toBe("https://api.web3forms.com/submit");
      expect(request?.method).toBe("POST");
      expect(JSON.parse(String(request?.body))).toEqual({
        access_key: expect.stringMatching(/^[a-f0-9-]{36}$/),
        from_name: "The Gifting Bloom",
        subject: "The Gifting Bloom | Gift enquiry",
        name: "Test Customer",
        email: "test@example.com",
        phone: "9876543210",
        "Delivery address": deliveryAddress,
        "Needed by": "2026-12-01",
        message: "Hi! I'd like to ask about Sunflower Bouquet.",
      });
    } finally {
      submit.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("resolves the homepage and published gallery items", () => {
    expect(resolvePage("/", catalogue).status).toBe(200);
    expect(resolvePage("/product/pocketful-of-sun", catalogue).title).toBe("Sunflower Bouquet");
    expect(resolvePage("/admin", catalogue).noIndex).toBe(true);
  });

  it.each(collectionPages)(
    "renders $path as a crawlable collection with product links",
    (collection) => {
      const product = catalogue.products.find((item) =>
        matchesCollection(item, collection.filter),
      )!;
      const html = renderToStaticMarkup(
        <MemoryRouter initialEntries={[collection.path]}>
          <App initialStore={catalogue} requestOrigin="https://example.com" />
        </MemoryRouter>,
      );
      expect(html).toContain(`href="https://example.com${collection.path}"`);
      expect(html).toContain(`href="/product/${product.slug}"`);
      expect(html).toContain('"@type":"BreadcrumbList"');
    },
  );

  it("uses the same indexability and canonical paths for the sitemap and storefront", () => {
    const product = { ...studioCollection[0]!, slug: "fleur-été" };
    const demo = { ...product, slug: "demo", is_demo: true };
    const store = { ...catalogue, products: [product, demo] };
    const paths = indexablePaths(store);
    expect(paths).toContain("/product/fleur-%C3%A9t%C3%A9");
    expect(paths).not.toContain("/product/demo");
    expect(paths).not.toContain("/keychains");
    expect(paths).not.toContain("/admin");
    for (const path of paths) {
      const page = resolvePage(path, store);
      expect(page.status).toBe(200);
      expect(page.noIndex).toBeFalsy();
      expect(page.canonicalPath).toBe(path);
    }
  });

  it("renders real product fields in JSON-LD and canonicalizes query variants", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/product/pocketful-of-sun/?utm_source=demo"]}>
        <App initialStore={catalogue} requestOrigin="https://example.com" />
      </MemoryRouter>,
    );
    const json = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1];
    expect(json).toBeDefined();
    const product = JSON.parse(json!)["@graph"].find(
      (item: { "@type": string }) => item["@type"] === "Product",
    );
    expect(product).toMatchObject({
      name: "Sunflower Bouquet",
      url: "https://example.com/product/pocketful-of-sun",
    });
    expect(product.image.every((image: string) => image.startsWith("https://example.com/"))).toBe(
      true,
    );
    expect(product).not.toHaveProperty("offers");
    expect(product).not.toHaveProperty("aggregateRating");
    expect(html).toContain('rel="canonical" href="https://example.com/product/pocketful-of-sun"');
  });

  it("links to Contact without carrying the current category filter", () => {
    render(
      <MemoryRouter initialEntries={["/bouquets?category=single-flowers"]}>
        <BloomShell store={catalogue} refreshStore={async () => {}}>
          <main />
        </BloomShell>
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Contact" })).toHaveAttribute("href", "/contact");
  });

  it("keeps the bouquet builder URL usable when the builder is paused", () => {
    expect(resolvePage("/customise", catalogue)).toMatchObject({
      title: bouquetBuilderEnabled ? "Design a bouquet" : "Contact",
      noIndex: !bouquetBuilderEnabled,
      status: 200,
    });
  });

  it("shows configured business details and a tap-to-call number in the footer", () => {
    const settings = { contact_address: "Studio address", contact_email: "gifts@example.com" };
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <BloomShell store={{ ...catalogue, settings }} refreshStore={async () => {}}>
          <main />
        </BloomShell>
      </MemoryRouter>,
    );
    expect(html).toContain("Studio address");
    expect(html).toContain('href="mailto:gifts@example.com"');
    expect(html).toContain('href="tel:+918767980311"');
    expect(html).not.toContain(">Discover<");
  });

  it("shows the business address and email in Contact and the footer with blank settings", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <BloomShell
          store={{ ...catalogue, settings: { contact_address: " ", contact_email: "" } }}
          refreshStore={async () => {}}
        >
          <Contact />
        </BloomShell>
      </MemoryRouter>,
    );
    expect(html.match(/Uruli Kanchan, Pune - 412202, Maharashtra/g)).toHaveLength(2);
    expect(html.match(/href="mailto:thegiftingbloom11@gmail\.com"/g)).toHaveLength(2);
  });

  it("uses studio photographs and keeps existing mini gift links working", () => {
    const categories = new Set(studioCollection.map((product) => product.category));
    expect(categories.size).toBe(7);
    expect(studioCollection.every((product) => product.image_url && !product.is_demo)).toBe(true);
    expect(
      studioCollection.filter((product) => matchesProductCategory(product.category, "mini-gifts")),
    ).toHaveLength(31);
    const photos = studioCollection.flatMap(({ image_url, images }) => [image_url, ...images]);
    expect(new Set(photos).size).toBe(64);
  });

  it("shows homepage collection gifts in their requested positions with their photos", () => {
    const { container } = render(
      <MemoryRouter>
        <BloomShell store={catalogue} refreshStore={async () => {}}>
          <Gallery embedded />
        </BloomShell>
      </MemoryRouter>,
    );
    const collection = within(container.querySelector<HTMLElement>("#collection")!);
    expect(collection.getByRole("heading", { name: "Find a bloom to give." })).toBeInTheDocument();
    expect(collection.getByRole("link", { name: "Car Dashboard Pots" })).toHaveAttribute(
      "href",
      "/car-dashboard-pots",
    );
    const cards = collection.getAllByRole("article");
    const gifts = [
      [0, "Sunflower Bouquet", "pocketful-of-sun", "sunflower-bouquet-angle"],
      [1, "Lavender Lily Bouquet with Peach Ribbon", "lavender-lily-bouquet-peach-ribbon"],
      [2, "Blush Flower Dashboard Pot", "blush-flower-dashboard-pot"],
      [3, "Red Lily in Pink Marble Wrap", "red-lily-pink-marble-wrap"],
      [8, "Sunflower and Daisy Bouquet in Pink Mesh", "sunflower-daisy-bouquet-pink-mesh"],
      [12, "Sunflower and Daisy Bouquet with Gold Bow", "sunflower-daisy-bouquet-gold-bow"],
    ] as const;
    gifts.forEach(([index, name, slug, photo = slug]) => {
      const card = within(cards[index]!);
      const href = "/product/" + slug;
      expect(card.getByRole("link", { name })).toHaveAttribute("href", href);
      expect(card.getByRole("img")).toHaveAttribute(
        "src",
        expect.stringContaining("/collection/" + photo + ".jpg"),
      );
      expect(resolvePage(href, catalogue)).toMatchObject({ status: 200, title: name });
    });
    expect(
      collection
        .getAllByText("Most Selling")
        .map((badge) => badge.closest("article")?.dataset["productSlug"]),
    ).toEqual([
      "pocketful-of-sun",
      "lavender-lily-bouquet-peach-ribbon",
      "lavender-letter",
      "sunflower-daisy-bouquet-pink-mesh",
      "kraft-sunflower-daisy-bouquet",
    ]);
  });

  it("keeps live catalogue entries without duplicating studio products or returning old demos", () => {
    const original = studioCollection[0]!;
    const cloudEdit = { ...original, id: "cloud-product", name: "Live sunflower bouquet" };
    const demo = { ...original, id: "demo-product", slug: "old-demo", is_demo: true };
    const result = withStudioCollection([cloudEdit, demo]);
    expect(result).toHaveLength(studioCollection.length);
    expect(result[0]).toEqual(cloudEdit);
  });

  it("shows studio alternate photos when the live product has no gallery of its own", () => {
    const product = studioCollection.find(({ slug }) => slug === "lavender-letter")!;
    const liveProduct = { ...product, id: "cloud-lavender", images: [] };
    const liveGallery = { ...liveProduct, images: ["https://example.com/lavender-detail.jpg"] };
    const findProduct = (catalogue: typeof studioCollection) =>
      catalogue.find(({ slug }) => slug === product.slug);

    expect(findProduct(withStudioCollection([liveProduct]))).toEqual({
      ...liveProduct,
      images: product.images,
    });
    expect(findProduct(withStudioCollection([liveGallery]))).toEqual(liveGallery);
  });

  it("redirects the legacy gallery URL with its occasion filter", () => {
    expect(galleryRedirect(new URL("https://example.com/shop?occasion=Just%20Because"))).toBe(
      "/?occasion=Just+Because#collection",
    );
  });

  it("redirects old category URLs to clean collection paths", () => {
    expect(categoryRedirect(new URLSearchParams("category=car-dashboard-pots"))).toBe(
      "/car-dashboard-pots",
    );
    expect(
      galleryRedirect(new URL("https://example.com/shop?category=bouquets&occasion=Birthdays")),
    ).toBe("/bouquets?occasion=Birthdays");
    expect(
      categoryRedirect(new URLSearchParams("category=bouquets&gift=pocketful-of-sun")),
    ).toBeUndefined();
  });

  it("finds typed colours in catalogue descriptions and recognises named shades", () => {
    const reds = studioCollection.filter((product) => matchesProductColours(product, "  rEd  "));
    expect(reds.map(({ slug }) => slug)).toEqual(
      expect.arrayContaining([
        "wrapped-red-lily",
        "red-lily-bouquet",
        "burgundy-lily-bouquet",
        "red-green-single-diya-holder",
        "red-yellow-diya-holders",
        "shubh-labh-hangings",
      ]),
    );
    expect(reds.map(({ slug }) => slug)).not.toContain("wrapped-pink-lily");
  });

  it("matches each colour in a typed combination", () => {
    const redAndGreen = studioCollection.filter((product) =>
      matchesProductColours(product, "Red & green"),
    );
    expect(redAndGreen.map(({ slug }) => slug)).toContain("red-green-diya-holders");
    expect(redAndGreen.map(({ slug }) => slug)).not.toContain("wrapped-red-lily");
    expect(studioCollection.some((product) => matchesProductColours(product, "unlisted"))).toBe(
      false,
    );
  });

  it.each([
    "/cart",
    "/checkout",
    "/wishlist",
    "/order-confirmation",
    "/shipping-policy",
    "/return-refund-policy",
  ])("returns not found for %s", (path) => expect(resolvePage(path, catalogue).status).toBe(404));
});
