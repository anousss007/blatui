@props([
    'id' => null,
    'name' => null,
    'value' => 'on',
    'checked' => false,
    'disabled' => false,
    'indeterminate' => false,
    'native' => false,
])

@php
    // Livewire bridge — a native checkbox binds wire:model on the real <input>; the custom (Alpine)
    // one binds its `checked` state through $blatModel instead (see blatui-core.js), with the
    // property path travelling as a data attribute so a morph can re-point it. No-op without Livewire.
    // Bound to an array, it works like a native checkbox: the array holds the values of the ticked
    // ones, compared as strings since the server may hold integer ids. Issue #72.
    $wireModel = \Illuminate\View\ComponentAttributeBag::hasMacro('wire') ? $attributes->wire('model') : null;
    $hasWire = $wireModel && is_string($wireModel->value()) && $wireModel->value() !== '';
    if (! $native && $hasWire) {
        $attributes = $attributes->whereDoesntStartWith('wire:model')->merge(array_filter([
            'data-blat-model' => $wireModel->value(),
            'data-blat-model-live' => $wireModel->hasModifier('live') ? '1' : null,
        ]));
    }
@endphp

@if ($native)
    {{-- Real native checkbox for no-JS / native-submit form layers. Styled via the
         .blat-checkbox foundations utility (accent-color). `indeterminate` needs JS and is
         not supported here — use the default (Alpine) checkbox if you need it. --}}
    <input
        type="checkbox"
        @if ($id) id="{{ $id }}" @endif
        @if ($name) name="{{ $name }}" @endif
        value="{{ $value }}"
        @checked($checked)
        @disabled($disabled)
        data-slot="checkbox"
        {{ $attributes->twMerge('blat-checkbox') }}
    />
@else
    <button
        type="button"
        role="checkbox"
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
            indeterminate: @js((bool) $indeterminate),
        }"
        :data-state="indeterminate ? 'indeterminate' : checked ? 'checked' : 'unchecked'"
        :aria-checked="indeterminate ? 'mixed' : checked.toString()"
        @click="indeterminate ? ((indeterminate = false), (checked = true)) : (checked = ! checked)"
        @if ($disabled) disabled @endif
        data-slot="checkbox"
        {{ $attributes->twMerge('peer border-input dark:bg-input/30 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground data-[state=indeterminate]:border-primary focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive size-4 shrink-0 rounded-[4px] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 flex items-center justify-center') }}
    >
        <span
            data-slot="checkbox-indicator"
            class="flex items-center justify-center text-current transition-none"
            x-show="checked || indeterminate"
            x-cloak
        >
            <x-lucide-minus class="size-3.5" x-show="indeterminate" aria-hidden="true" />
            <x-lucide-check class="size-3.5" x-show="! indeterminate" aria-hidden="true" />
        </span>
        {{-- Hidden (non-interactive) input carries the value for form submission; type=hidden
             is valid inside a button and avoids a nested interactive control. --}}
        @if ($name)
            <input type="hidden" :name="checked && ! indeterminate ? @js($name) : null" value="{{ $value }}" />
        @endif
    </button>
@endif
