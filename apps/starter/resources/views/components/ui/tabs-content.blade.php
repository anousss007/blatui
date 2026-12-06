@props(['value' => null])

{{--
    Panels are cloaked until Alpine starts, except the selected one: <x-ui.tabs> drops the x-cloak
    that sits right before data-blat-tab-cloak on the panel matching its value, so that panel shows
    from the first paint. Pass :x-cloak="false" to leave any panel uncloaked.
--}}
@php
    $cloak = $attributes->get('x-cloak', true) !== false;
@endphp

<div
    data-slot="tabs-content"
    role="tabpanel"
    tabindex="0"
    :id="$id('blat-tabpanel', @js($value))"
    :aria-labelledby="$id('blat-tab', @js($value))"
    x-show="tab === @js($value)"
    @if ($cloak) x-cloak data-blat-tab-cloak="{{ $value }}" @endif
    {{ $attributes->except('x-cloak')->twMerge('flex-1 outline-none') }}
>
    {{ $slot }}
</div>
