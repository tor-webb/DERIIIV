import React from 'react';

type TProps = {
    accepted: boolean;
    onChange: (accepted: boolean) => void;
};

const ControlledSimulationDisclosure = ({ accepted, onChange }: TProps) => (
    <section className='capital-simulation-disclosure' aria-label='Controlled simulation disclosure'>
        <strong>Controlled simulation — please read before trading</strong>
        <p>
            Deriv supplies live market quotes for display, but your win or loss is influenced by an
            administrator-configured probability for your account. Outcomes are not determined solely
            by market movements. This is a controlled simulation, not genuine Deriv trading and not
            evidence of real-market trading performance.
        </p>
        <label>
            <input
                type='checkbox'
                checked={accepted}
                onChange={event => onChange(event.target.checked)}
            />
            I understand that outcomes are influenced by the configured simulation probability.
        </label>
    </section>
);

export default ControlledSimulationDisclosure;
