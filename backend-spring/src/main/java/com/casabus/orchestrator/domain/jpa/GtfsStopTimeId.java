package com.casabus.orchestrator.domain.jpa;

import java.io.Serializable;
import java.util.Objects;

/** Composite key of {@code gtfs_stop_times}: (tripId, stopSequence). */
public class GtfsStopTimeId implements Serializable {

    private String tripId;
    private Integer stopSequence;

    public GtfsStopTimeId() {
    }

    public GtfsStopTimeId(String tripId, Integer stopSequence) {
        this.tripId = tripId;
        this.stopSequence = stopSequence;
    }

    @Override
    public boolean equals(Object other) {
        if (!(other instanceof GtfsStopTimeId that)) {
            return false;
        }
        return Objects.equals(tripId, that.tripId) && Objects.equals(stopSequence, that.stopSequence);
    }

    @Override
    public int hashCode() {
        return Objects.hash(tripId, stopSequence);
    }
}
