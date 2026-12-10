/* Shared display metadata. Recipe identifiers are never changed.
 * Full names, standard names and reference units: PCMDI CMIP6 CMOR tables
 * https://github.com/PCMDI/cmip6-cmor-tables/tree/main/Tables
 * Concise labels are editorial; reference units are not inferred output units.
 */
globalThis.StudioVariables = (() => {
  const catalogue = {
    "tas": ["Surface air temperature", "Near-Surface Air Temperature", "air_temperature", "K"],
    "tasmin": ["Minimum air temperature", "Daily Minimum Near-Surface Air Temperature", "air_temperature", "K"],
    "tasmax": ["Maximum air temperature", "Daily Maximum Near-Surface Air Temperature", "air_temperature", "K"],
    "tos": ["Sea surface temperature", "Sea Surface Temperature", "sea_surface_temperature", "degC"],
    "thetao": ["Ocean potential temperature", "Sea Water Potential Temperature", "sea_water_potential_temperature", "degC"],
    "so": ["Ocean salinity", "Sea Water Salinity", "sea_water_salinity", "0.001"],
    "sos": ["Sea surface salinity", "Sea Surface Salinity", "sea_surface_salinity", "0.001"],
    "pr": ["Precipitation", "Precipitation", "precipitation_flux", "kg m-2 s-1"],
    "prsn": ["Snowfall", "Snowfall Flux", "snowfall_flux", "kg m-2 s-1"],
    "psl": ["Sea level pressure", "Sea Level Pressure", "air_pressure_at_mean_sea_level", "Pa"],
    "ps": ["Surface pressure", "Surface Air Pressure", "surface_air_pressure", "Pa"],
    "ta": ["Air temperature", "Air Temperature", "air_temperature", "K"],
    "ua": ["Eastward wind", "Eastward Wind", "eastward_wind", "m s-1"],
    "va": ["Northward wind", "Northward Wind", "northward_wind", "m s-1"],
    "uas": ["Surface eastward wind", "Eastward Near-Surface Wind", "eastward_wind", "m s-1"],
    "vas": ["Surface northward wind", "Northward Near-Surface Wind", "northward_wind", "m s-1"],
    "sfcWind": ["Surface wind speed", "Near-Surface Wind Speed", "wind_speed", "m s-1"],
    "zg": ["Geopotential height", "Geopotential Height", "geopotential_height", "m"],
    "hus": ["Specific humidity", "Specific Humidity", "specific_humidity", "1"],
    "huss": ["Surface specific humidity", "Near-Surface Specific Humidity", "specific_humidity", "1"],
    "hurs": ["Surface relative humidity", "Near-Surface Relative Humidity", "relative_humidity", "%"],
    "hur": ["Relative humidity", "Relative Humidity", "relative_humidity", "%"],
    "clt": ["Cloud cover", "Total Cloud Cover Percentage", "cloud_area_fraction", "%"],
    "clw": ["Cloud liquid water", "Mass Fraction of Cloud Liquid Water", "mass_fraction_of_cloud_liquid_water_in_air", "kg kg-1"],
    "clivi": ["Ice water path", "Ice Water Path", "atmosphere_mass_content_of_cloud_ice", "kg m-2"],
    "clwvi": ["Condensed water path", "Condensed Water Path", "atmosphere_mass_content_of_cloud_condensed_water", "kg m-2"],
    "evspsbl": ["Evapotranspiration", "Evaporation Including Sublimation and Transpiration", "water_evapotranspiration_flux", "kg m-2 s-1"],
    "mrso": ["Soil moisture", "Total Soil Moisture Content", "mass_content_of_water_in_soil", "kg m-2"],
    "mrsos": ["Upper soil moisture", "Moisture in Upper Portion of Soil Column", "mass_content_of_water_in_soil_layer", "kg m-2"],
    "mrro": ["Total runoff", "Total Runoff", "runoff_flux", "kg m-2 s-1"],
    "mrros": ["Surface runoff", "Surface Runoff", "surface_runoff_flux", "kg m-2 s-1"],
    "snw": ["Snow amount", "Surface Snow Amount", "surface_snow_amount", "kg m-2"],
    "snd": ["Snow depth", "Snow Depth", "surface_snow_thickness", "m"],
    "siconc": ["Sea ice concentration", "Sea-Ice Area Percentage (Ocean Grid)", "sea_ice_area_fraction", "%"],
    "sithick": ["Sea ice thickness", "Sea Ice Thickness", "sea_ice_thickness", "m"],
    "sitemptop": ["Sea ice temperature", "Surface Temperature of Sea Ice", "sea_ice_surface_temperature", "K"],
    "siu": ["Sea ice X velocity", "X-Component of Sea-Ice Velocity", "sea_ice_x_velocity", "m s-1"],
    "siv": ["Sea ice Y velocity", "Y-Component of Sea-Ice Velocity", "sea_ice_y_velocity", "m s-1"],
    "uo": ["Ocean X velocity", "Sea Water X Velocity", "sea_water_x_velocity", "m s-1"],
    "vo": ["Ocean Y velocity", "Sea Water Y Velocity", "sea_water_y_velocity", "m s-1"],
    "wo": ["Ocean vertical velocity", "Sea Water Vertical Velocity", "upward_sea_water_velocity", "m s-1"],
    "zos": ["Sea surface height", "Sea Surface Height Above Geoid", "sea_surface_height_above_geoid", "m"],
    "mlotst": ["Mixed layer thickness", "Ocean Mixed Layer Thickness Defined by Sigma T", "ocean_mixed_layer_thickness_defined_by_sigma_t", "m"],
    "msftmz": ["Meridional overturning", "Ocean Meridional Overturning Mass Streamfunction", "ocean_meridional_overturning_mass_streamfunction", "kg s-1"],
    "msftyz": ["Ocean Y overturning", "Ocean Y Overturning Mass Streamfunction", "ocean_y_overturning_mass_streamfunction", "kg s-1"],
    "rsds": ["Surface incoming shortwave", "Surface Downwelling Shortwave Radiation", "surface_downwelling_shortwave_flux_in_air", "W m-2"],
    "rsus": ["Surface outgoing shortwave", "Surface Upwelling Shortwave Radiation", "surface_upwelling_shortwave_flux_in_air", "W m-2"],
    "rlds": ["Surface incoming longwave", "Surface Downwelling Longwave Radiation", "surface_downwelling_longwave_flux_in_air", "W m-2"],
    "rlus": ["Surface outgoing longwave", "Surface Upwelling Longwave Radiation", "surface_upwelling_longwave_flux_in_air", "W m-2"],
    "rsdt": ["TOA incoming shortwave", "TOA Incident Shortwave Radiation", "toa_incoming_shortwave_flux", "W m-2"],
    "rsut": ["TOA outgoing shortwave", "TOA Outgoing Shortwave Radiation", "toa_outgoing_shortwave_flux", "W m-2"],
    "rlut": ["TOA outgoing longwave", "TOA Outgoing Longwave Radiation", "toa_outgoing_longwave_flux", "W m-2"],
    "rsutcs": ["Clear-sky TOA shortwave", "TOA Outgoing Clear-Sky Shortwave Radiation", "toa_outgoing_shortwave_flux_assuming_clear_sky", "W m-2"],
    "rlutcs": ["Clear-sky TOA longwave", "TOA Outgoing Clear-Sky Longwave Radiation", "toa_outgoing_longwave_flux_assuming_clear_sky", "W m-2"],
    "rsdscs": ["Clear-sky incoming shortwave", "Surface Downwelling Clear-Sky Shortwave Radiation", "surface_downwelling_shortwave_flux_in_air_assuming_clear_sky", "W m-2"],
    "rsuscs": ["Clear-sky outgoing shortwave", "Surface Upwelling Clear-Sky Shortwave Radiation", "surface_upwelling_shortwave_flux_in_air_assuming_clear_sky", "W m-2"],
    "rldscs": ["Clear-sky incoming longwave", "Surface Downwelling Clear-Sky Longwave Radiation", "surface_downwelling_longwave_flux_in_air_assuming_clear_sky", "W m-2"],
    "hfls": ["Latent heat flux", "Surface Upward Latent Heat Flux", "surface_upward_latent_heat_flux", "W m-2"],
    "hfss": ["Sensible heat flux", "Surface Upward Sensible Heat Flux", "surface_upward_sensible_heat_flux", "W m-2"],
    "hfds": ["Ocean surface heat flux", "Downward Heat Flux at Sea Water Surface", "surface_downward_heat_flux_in_sea_water", "W m-2"],
    "tauu": ["Eastward wind stress", "Surface Downward Eastward Wind Stress", "surface_downward_eastward_stress", "Pa"],
    "tauv": ["Northward wind stress", "Surface Downward Northward Wind Stress", "surface_downward_northward_stress", "Pa"],
    "areacella": ["Atmospheric cell area", "Grid-Cell Area for Atmospheric Grid Variables", "cell_area", "m2"],
    "areacello": ["Ocean cell area", "Grid-Cell Area for Ocean Variables", "cell_area", "m2"],
    "sftlf": ["Land fraction", "Percentage of the Grid Cell Occupied by Land (Including Lakes)", "land_area_fraction", "%"],
    "sftof": ["Sea fraction", "Sea Area Percentage", "sea_area_fraction", "%"],
    "deptho": ["Sea floor depth", "Sea Floor Depth Below Geoid", "sea_floor_depth_below_geoid", "m"],
    "thkcello": ["Ocean cell thickness", "Ocean Model Cell Thickness", "cell_thickness", "m"],
    "volcello": ["Ocean cell volume", "Ocean Grid-Cell Volume", "ocean_volume", "m3"],
    "co2": ["CO₂ concentration", "Mole Fraction of CO2", "mole_fraction_of_carbon_dioxide_in_air", "mol mol-1"],
    "gpp": ["Gross primary production", "Carbon Mass Flux out of Atmosphere Due to Gross Primary Production on Land [kgC m-2 s-1]", "gross_primary_productivity_of_biomass_expressed_as_carbon", "kg m-2 s-1"],
    "npp": ["Net primary production", "Net Primary Production on Land as Carbon Mass Flux [kgC m-2 s-1]", "net_primary_productivity_of_biomass_expressed_as_carbon", "kg m-2 s-1"],
    "cVeg": ["Vegetation carbon", "Carbon Mass in Vegetation", "vegetation_carbon_content", "kg m-2"],
    "cSoil": ["Soil carbon", "Carbon Mass in Model Soil Pool", "soil_mass_content_of_carbon", "kg m-2"],
    "lai": ["Leaf area index", "Leaf Area Index", "leaf_area_index", "1"],
    "nbp": ["Net biospheric production", "Carbon Mass Flux out of Atmosphere Due to Net Biospheric Production on Land [kgC m-2 s-1]", "surface_net_downward_mass_flux_of_carbon_dioxide_expressed_as_carbon_due_to_all_land_processes", "kg m-2 s-1"],
    "fgco2": ["Ocean CO₂ flux", "Surface Downward Mass Flux of Carbon as CO2 [kgC m-2 s-1]", "surface_downward_mass_flux_of_carbon_dioxide_expressed_as_carbon", "kg m-2 s-1"],
    "dissic": ["Dissolved inorganic carbon", "Dissolved Inorganic Carbon Concentration", "mole_concentration_of_dissolved_inorganic_carbon_in_sea_water", "mol m-3"],
    "talk": ["Alkalinity", "Total Alkalinity", "sea_water_alkalinity_expressed_as_mole_equivalent", "mol m-3"],
    "o2": ["Dissolved oxygen", "Dissolved Oxygen Concentration", "mole_concentration_of_dissolved_molecular_oxygen_in_sea_water", "mol m-3"],
    "no3": ["Nitrate", "Dissolved Nitrate Concentration", "mole_concentration_of_nitrate_in_sea_water", "mol m-3"],
    "po4": ["Inorganic phosphorus", "Total Dissolved Inorganic Phosphorus Concentration", "mole_concentration_of_dissolved_inorganic_phosphorus_in_sea_water", "mol m-3"],
    "si": ["Inorganic silicon", "Total Dissolved Inorganic Silicon Concentration", "mole_concentration_of_dissolved_inorganic_silicon_in_sea_water", "mol m-3"],
    "chl": ["Chlorophyll", "Mass Concentration of Total Phytoplankton Expressed as Chlorophyll in Sea Water", "mass_concentration_of_phytoplankton_expressed_as_chlorophyll_in_sea_water", "kg m-3"],
    "intpp": ["Ocean primary production", "Primary Organic Carbon Production by All Types of Phytoplankton", "net_primary_mole_productivity_of_biomass_expressed_as_carbon_by_phytoplankton", "mol m-2 s-1"],
  };
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  function info(value) {
    const item = typeof value === 'string' ? {short_name: value} : value || {};
    const detail = item.detail || item;
    const code = String(item.short_name || item.name || '');
    const entry = Object.hasOwn(catalogue, code) ? catalogue[code] : [];
    const standardName = typeof detail.standard_name === 'string' ? detail.standard_name : '';
    const declaredName = (typeof detail.long_name === 'string' ? detail.long_name : '') || standardName.replaceAll('_', ' ');
    return {code, label: declaredName || entry[0] || code,
      fullName: declaredName || entry[1] || code, standardName: standardName || entry[2] || '',
      units: detail.units ?? entry[3] ?? '', referenceUnits: detail.units == null && Boolean(entry[3])};
  }
  function text(value) {
    const item = info(value);
    return item.label === item.code ? item.code : `${item.label} (${item.code})`;
  }
  function description(value) {
    const item = info(value);
    return [item.fullName === item.code ? item.code : `${item.fullName} (${item.code})`,
      item.units && `${item.referenceUnits ? 'CMIP6 reference units' : 'Units'}: ${item.units}`].filter(Boolean).join(' · ');
  }
  function html(value, compact = false) {
    const item = info(value);
    return `<span class="variable-label${compact ? ' variable-compact' : ''}" data-variable-description="${escape(description(value))}">${!compact && item.label !== item.code ? `<span class="variable-readable">${escape(item.label)}</span> ` : ''}<code class="variable-code">${escape(item.code)}</code></span>`;
  }
  function details(value) {
    const item = info(value);
    return `<div class="variable-details"><p>${escape(item.fullName)}</p>${item.units ? `<small>${item.referenceUnits ? 'CMIP6 reference units' : 'Units'}: ${escape(item.units)}</small>` : ''}</div>`;
  }
  function search(value) {
    const item = info(value);
    return [item.code, item.label, item.fullName, item.standardName, item.standardName.replaceAll('_', ' ')].join(' ').toLowerCase();
  }

  // One tooltip serves mouse and keyboard users without adding a tab stop per code.
  function installTooltips() {
    const tooltip = document.createElement('div');
    tooltip.id = 'variableTooltip'; tooltip.className = 'variable-tooltip';
    tooltip.setAttribute('role', 'tooltip'); tooltip.hidden = true;
    document.body.append(tooltip);
    let owner;
    const hide = () => {
      if (owner) {
        const ids = (owner.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== tooltip.id);
        if (ids.length) owner.setAttribute('aria-describedby', ids.join(' ')); else owner.removeAttribute('aria-describedby');
      }
      tooltip.hidden = true; owner = null;
    };
    const show = event => {
      const target = event.target.closest?.('[data-variable-description]')
        || event.target.closest?.('button, label, select')?.querySelector('[data-variable-description]');
      if (!target) { hide(); return; }
      hide(); owner = event.type === 'focusin' ? event.target : target;
      tooltip.textContent = target.dataset.variableDescription; tooltip.hidden = false;
      owner.setAttribute('aria-describedby', [owner.getAttribute('aria-describedby'), tooltip.id].filter(Boolean).join(' '));
      const rect = target.getBoundingClientRect(), box = tooltip.getBoundingClientRect();
      tooltip.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8))}px`;
      tooltip.style.top = `${Math.max(8, rect.bottom + box.height + 16 > window.innerHeight ? rect.top - box.height - 8 : rect.bottom + 8)}px`;
    };
    document.addEventListener('pointerover', show);
    document.addEventListener('focusin', show);
    document.addEventListener('pointerout', event => { if (!event.target.contains(event.relatedTarget)) hide(); });
    document.addEventListener('focusout', hide);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
    document.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
  }
  return {info, text, description, html, details, search, installTooltips};
})();
