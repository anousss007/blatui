@props([
    'id' => null,
    'name' => null,
    'value' => 'on',
    'checked' => false,
    'disabled' => false,
    'size' => 'default',   // sm | default | lg
])

@php
    // Livewire bridge — bind Alpine state to a consumer's wire:model when present. The property
    // path travels as a data attribute rather than baked into x-data (which Alpine evaluates once),
    // so a morph that re-points or re-mounts the component is followed. $blatModel reads and writes
    // the Livewire property directly; without Livewire it just holds the value locally, so the
    // component still works in plain Blade/Alpine. See the bridge in blatui-core.js.
    // Bound to an array, it works like a native checkbox: the array holds the values of the switches
    // that are on, compared as strings since the server may hold integer ids. Issue #72.
    $wireModel = \Illuminate\View\ComponentAttributeBag::hasMacro('wire') ? $attributes->wire('model') : null;
    $hasWire = $wireModel && is_string($wireModel->value()) && $wireModel->value() !== '';
    if ($hasWire) {
        $attributes = $attributes->whereDoesntStartWith('wire:model')->merge(array_filter([
            'data-blat-model' => $wireModel->value(),
            'data-blat-model-live' => $wireModel->hasModifier('live') ? '1' : null,
        ]));
    }
@endphp

@php
    $track = match ($size) {
        'sm' => 'h-4 w-7',
        'lg' => 'h-6 w-10',
        // Width already scales with --spacing (w-8); the height is derived from it so the
        // pill keeps its ratio when a theme changes the spacing scale. 4.6 × .25rem = 1.15rem,
        // the shadcn value, so nothing moves at the default.
        default => 'h-[calc(var(--spacing)*4.6)] w-8',
    };
    $thumb = match ($size) {
        'sm' => 'size-3.5',
        'lg' => 'size-5',
        default => 'size-4',
    };
@endphp

<button
    type="button"
    role="switch"
    @if ($id) id="{{ $id }}" @endif
    data-blat-value="{{ json_encode((bool) $checked) }}"
    x-data="{
        _model: $blatModel(),
        _option: String(@js($value)),
        get checked() {
            const model = this._model.value;

            return Array.isArray(model) ? model.map(String).includes(this._option) : !! model;
        },
        set checked(on) {
            const model = this._model.value;

            if (! Array.isArray(model)) this._model.value = on;
            else this._model.value = on ? [...model, this._option] : model.filter((item) => String(item) !== this._option);
        },
    }"
    :data-state="checked ? 'checked' : 'unchecked'"
    :aria-checked="checked"
    @click="checked = ! checked"
    @if ($disabled) disabled @endif
    data-slot="switch"
    {{ $attributes->twMerge("peer data-[state=checked]:bg-primary data-[state=unchecked]:bg-input focus-visible:border-ring focus-visible:ring-ring/50 dark:data-[state=unchecked]:bg-input/80 inline-flex {$track} shrink-0 items-center rounded-full border border-transparent shadow-xs transition-all outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50") }}
>
    <span
        data-slot="switch-thumb"
        :data-state="checked ? 'checked' : 'unchecked'"
        class="bg-background dark:data-[state=unchecked]:bg-foreground dark:data-[state=checked]:bg-primary-foreground pointer-events-none block {{ $thumb }} rounded-full ring-0 transition-transform data-[state=checked]:translate-x-[calc(100%-2px)] data-[state=unchecked]:translate-x-0"
    ></span>
    @if ($name)
        <input type="hidden" :name="checked ? @js($name) : null" value="{{ $value }}" />
    @endif
</button>
