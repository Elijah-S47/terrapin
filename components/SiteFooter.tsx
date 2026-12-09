export default function SiteFooter() {
  return (
    <footer className="bg-[#172119] px-6 py-10 text-[#f7f0e4] sm:px-10 lg:px-16">
      <div className="mx-auto grid max-w-[1280px] gap-8 sm:grid-cols-2 lg:grid-cols-[1fr_1.2fr_auto] lg:items-start">
        <div>
          <a
            href="#top"
            className="font-serif text-3xl tracking-[.04em] transition-colors hover:text-[#e2a1a6]"
          >
            TERRAPIN
          </a>
          <p className="mt-2 text-sm text-[#f7f0e4]/65">
            Massage · Casper, Wyoming
          </p>
        </div>

        <div className="space-y-2 text-sm text-[#f7f0e4]/75">
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-[#f7f0e4]">
            Visit
          </p>
          <p>Located inside Lifetime Fitness</p>
          <a
            href="https://maps.google.com/?q=300+Landmark+Dr,+Casper,+WY+82609"
            target="_blank"
            rel="noopener noreferrer"
            className="block underline decoration-[#f7f0e4]/35 underline-offset-4 transition-colors hover:text-white"
          >
            300 Landmark Dr, Casper, WY 82609
          </a>
          <a
            href="tel:+18339047267"
            className="inline-block transition-colors hover:text-white"
          >
            Call or text (833) 904-7267
          </a>
        </div>

        <nav
          aria-label="Footer navigation"
          className="flex flex-wrap gap-x-6 gap-y-3 text-sm text-[#f7f0e4]/80"
        >
          <a href="#explore" className="transition-colors hover:text-white">
            Services
          </a>
          <a href="#about" className="transition-colors hover:text-white">
            About
          </a>
          <a href="#location" className="transition-colors hover:text-white">
            Location
          </a>
          <a
            href="#book"
            className="transition-colors hover:text-white"
          >
            Book
          </a>
        </nav>
      </div>

      <div className="mx-auto mt-8 flex max-w-[1280px] flex-col gap-4 border-t border-[#f7f0e4]/15 pt-5 text-xs text-[#f7f0e4]/50 sm:flex-row sm:items-center sm:justify-between">
        <p>© {new Date().getFullYear()} Terrapin Massage.</p>
        <p>At Nature&apos;s Pace.</p>
        <a
          href="https://lyriasmedia.com/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex w-fit items-baseline gap-1.5 transition-colors hover:text-[#f7f0e4]"
          aria-label="Website by LYRIAS MEDIA"
        >
          <span>Website by</span>
          <span className="font-spartan text-base tracking-[.03em] text-[#f7f0e4]">
            LYRIAS MEDIA
          </span>
        </a>
      </div>
    </footer>
  );
}
