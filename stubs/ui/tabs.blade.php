@props(['value' => null, 'orientation' => 'horizontal'])

@php
    // Panels render before this view, each cloaked and tagged with its value. Uncloak the selected
    // one so it paints before Alpine starts; keep x-cloak on the others. Every marker goes, so an
    // outer <x-ui.tabs> never sees the panels of a nested one.
    $selected = $value === null ? null : e($value);
    $panels = (string) $slot;
    $panels = preg_replace_callback(
        '/\s+x-cloak\s+data-blat-tab-cloak="([^"]*)"/',
        fn ($m) => $m[1] === $selected ? '' : ' x-cloak',
        $panels,
    ) ?? $panels;
@endphp

<div
    data-slot="tabs"
    x-data="{ tab: @js($value), orientation: @js($orientation) }"
    x-id="['blat-tab', 'blat-tabpanel']"
    :data-orientation="orientation"
    {{ $attributes->twMerge('flex flex-col gap-2') }}
>
    {!! $panels !!}
</div>
